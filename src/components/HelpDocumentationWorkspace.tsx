import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Download,
  Info,
  Printer,
  Search,
  ShieldCheck,
} from 'lucide-react';

export type FeatureAvailabilityLabel =
  | 'Available'
  | 'Available with limitations'
  | 'Planned / Not yet implemented'
  | 'Requires external configuration or credentials';

interface GuideSection {
  id: string;
  code: string;
  title: string;
  category: 'chapters' | 'tutorials' | 'roadmap';
  availability: FeatureAvailabilityLabel;
  summary: string;
  body: Array<{
    heading: string;
    paragraphs?: string[];
    steps?: string[];
    bullets?: string[];
    warning?: string;
    checklist?: string[];
  }>;
}

const GUIDE_VERSION = 'v1.8.0-phase6';

const GUIDE_SECTIONS: GuideSection[] = [
  {
    id: 'chapter-a',
    code: 'Chapter A',
    title: 'Getting Started & Workspace Setup',
    category: 'chapters',
    availability: 'Available',
    summary:
      'Install and launch GameDev AI Workspace, understand Desktop vs Browser Preview runtime modes, register a Unity or Unreal project, and check Gemini CLI & provider readiness.',
    body: [
      {
        heading: '1. Desktop Runtime vs Browser Preview',
        paragraphs: [
          'GameDev AI Workspace ships in two runtimes: the Electron Desktop application (Windows 11 / macOS / Linux) with real local disk, Git, Git Worktree, and Gemini CLI access; and the Browser Preview mode served by the Express Hub with an interactive virtual project and persistent SQLite team/execution database.',
          'Check the runtime button in the top-right corner of the Top Bar ("Electron Desktop" or "Browser Preview"). Clicking it opens the Runtime & Setup Guide modal with installation instructions and the Windows 11 desktop package download.',
        ],
      },
      {
        heading: '2. Connecting Local Gemini CLI (Native Agent Bridge)',
        steps: [
          'Install the official Google Gemini CLI locally: npm install -g @google/gemini-cli',
          'Authenticate once in your terminal by running `gemini` and completing Google sign-in. Credentials stay exclusively in your local Gemini CLI session — GameDev AI Workspace never asks for or stores raw API keys in the UI.',
          'Open the Gemini Agent view from the Top Bar or inspect Execution → Providers & Worktrees to confirm Native Agent Bridge health and active model.',
        ],
        warning:
          'Never launch Gemini with permission-bypass flags such as `--yolo`. GameDev AI Workspace launches Gemini CLI without bypass flags and enforces every file edit through the Local Agent Bridge.',
      },
      {
        heading: '3. Execution Providers (Native Agent Bridge vs Orca-managed Agent)',
        paragraphs: [
          'Hybrid Execution uses one authoritative Deterministic Control Plane with interchangeable execution providers. Open Execution → Providers & Worktrees to inspect live capabilities and Orca Integration Settings & Diagnostics.',
        ],
        bullets: [
          'Native Agent Bridge (Available): Wraps your local Gemini CLI adapter with FULL approval enforcement and VERIFIED execution trust across Flexible, Controlled, and Strict Deterministic modes.',
          'Orca-managed Agent (Available with limitations — Requires external configuration or credentials): Inspects your local Orca CLI (>= 0.5.0, or GAMEDEV_ORCA_BIN) via official JSON commands, supports Test Connection, Open Orca, and Recheck Capabilities, and strictly blocks --yolo or any permission-bypass flag.',
          'Fail-Closed Enforcement: Orca Manual mode alone does not prove end-to-end mutation approval interception. Unless verified interception hooks are reported, Orca remains INSUFFICIENT / UNVERIFIED and blocked from Strict Deterministic completion, with zero silent fallback.',
        ],
      },
      {
        heading: '4. Registering a Unity or Unreal Project',
        steps: [
          'Click "Register Project" in the top-right corner of the Top Bar.',
          'In Electron Desktop, click "Browse Folder" to select your local Unity (Assets/ + ProjectSettings/) or Unreal (*.uproject) directory. In Browser Preview, enter a sample project name and virtual path.',
          'Confirm registration. The workspace automatically scans the project directory, detects the engine version, and checks whether a Git repository is present.',
        ],
      },
    ],
  },
  {
    id: 'chapter-b',
    code: 'Chapter B',
    title: 'Main Workspace, Project Explorer & File Editor',
    category: 'chapters',
    availability: 'Available',
    summary:
      'Navigate the 3-column IDE layout, edit Unity C# / Unreal C++ scripts safely, attach files to Gemini Agent context, and review proposed diffs before any file changes.',
    body: [
      {
        heading: '1. Main Workspace Layout',
        bullets: [
          'Top Bar: Project breadcrumb, Engine & Git branch indicator, central mode switcher (Editor, Gemini Agent, Execution, Approvals, Team, Help), runtime indicator, and Register Project button.',
          'Left Sidebar: Switch between Explorer (file tree + code search), Projects (switch/refresh/remove), Git (branch, commit, revert), and Team quick links.',
          'Center Workbench: Hosts the active view (Code Editor, Gemini Agent Chat, Deterministic Execution Framework, Approval Diff Viewer, Team Collaboration, or Help & Documentation).',
          'Right Inspector: Live Pending Approvals queue, Gemini CLI status, active file metadata, and Team file claim toggles.',
          'Bottom Panel: Activity Log, File Recovery Snapshots, Git Checkpoints, Team Activity stream, and System Output.',
        ],
      },
      {
        heading: '2. Asking the Agent to Analyze Your Project',
        steps: [
          'Switch to the "Gemini Agent" view in the Top Bar.',
          'Attach relevant scripts by clicking the file chips in the Context bar (or click "Attach to Chat" in the Right Inspector while viewing a file in the Editor).',
          'Type a clear technical prompt (for example: "Review PlayerMovementController.cs for FixedUpdate frame-rate bugs and suggest a deterministic fix").',
          'Review the structured analysis. Any proposed file changes are staged as Approval Operations — no project file is modified until you explicitly approve it.',
        ],
      },
      {
        heading: '3. Safe Editing & Approval Boundary',
        paragraphs: [
          'Direct user edits in the Code Editor save with SHA-256 optimistic concurrency checks so stale tabs never overwrite external edits. Agent-proposed edits appear in the "Approvals" view with side-by-side/unified diffs and require explicit Approve or Reject actions.',
        ],
      },
    ],
  },
  {
    id: 'chapter-c',
    code: 'Chapter C',
    title: 'Agent Execution & Deterministic Framework',
    category: 'chapters',
    availability: 'Available',
    summary:
      'Use Execution Modes, Provider Selection, structured Task Contracts, plan-bound approvals, verification gates, Operation Replay, Task Re-execution, safe rollback, and Managed Git Worktrees.',
    body: [
      {
        heading: '1. Choosing an Execution Mode',
        bullets: [
          'Flexible Mode: Routine non-destructive file operations may proceed within granted RBAC permissions; destructive or sensitive steps (deletions, shell commands, dependency installs, Git mutations, config changes) still require explicit user approval.',
          'Controlled Mode (Default): Requires a validated structured Execution Plan and explicit user approval before running steps in sequence.',
          'Strict Deterministic Mode: Pins Git commit + SHA-256 file fingerprint, records fixed random seed, prompt version, model, dependencies, and runtime, rejects unplanned edits or unapproved tool calls, blocks silent retries, and requires a provider with FULL approval enforcement.',
        ],
        warning:
          'Honesty Notice: Strict Deterministic Mode strongly improves execution-layer reproducibility and auditability, but cannot guarantee identical outputs from a probabilistic LLM or nondeterministic external tools.',
      },
      {
        heading: '2. Execution State Machine Lifecycle',
        paragraphs: [
          'Every task moves through validated backend transitions persisted in SQLite so interrupted work can recover safely across restarts:',
          'IDLE → PLANNING → VALIDATION → AWAITING_APPROVAL → EXECUTING → VERIFYING → COMPLETED',
          'Terminal/exception states include REJECTED, BLOCKED (external project drift, file lock conflict, or unavailable verification tool), VERIFICATION_FAILED, ROLLBACK_REQUIRED, FAILED, and CANCELLED.',
        ],
      },
      {
        heading: '3. Plan-Bound Approvals & Tamper Protection',
        paragraphs: [
          'When you approve an Execution Plan, the backend computes a SHA-256 hash of the exact steps, target files, and content. If the plan changes after approval, the previous approval is immediately invalidated and the task returns to AWAITING_APPROVAL. If project files change externally after approval, execution pauses into BLOCKED and requires explicit revalidation.',
        ],
      },
      {
        heading: '4. Verification, Operation Replay & Task Re-execution',
        bullets: [
          'Mandatory Verification: A task cannot enter COMPLETED unless all required verification checks pass and all required verification tools are available.',
          'Operation Replay: Reproduces recorded file steps against the pinned baseline fingerprint. If live workspace state differs, replay is blocked. Non-idempotent side effects require explicit renewed authorization.',
          'Task Re-execution (Gemini): Creates a brand-new attempt with a fresh Execution Plan that ALWAYS stops in AWAITING_APPROVAL for fresh user sign-off.',
          'Safe Rollback: Restores only files modified by that task and preserves any file modified externally by you or a teammate after the task ran.',
        ],
      },
      {
        heading: '5. Managed Git Worktrees (Desktop Git Repositories)',
        paragraphs: [
          'In Execution → Providers & Worktrees, desktop users with a local Git repository can inspect all linked and unmanaged Git worktrees, create isolated per-task branch worktrees, detect conflicting team branches, and safely remove clean worktrees.',
        ],
        warning:
          'Git Worktrees are development isolation mechanisms, NOT security sandboxes. Safe removal NEVER uses `git worktree remove --force` and always refuses to delete a worktree containing uncommitted or untracked changes.',
      },
      {
        heading: '6. Safe Provider Switching, External Change Detection & Launch Reliability',
        bullets: [
          'One Task, One Active Execution Owner: A task cannot execute simultaneously on Native Agent Bridge and Orca. Active provider sessions and launch operation IDs are persisted in SQLite (`provider_sessions`) to prevent duplicate launches after interrupted responses.',
          'External Change Detection: Click "Check External Changes" on any active task to compare live files and Git status against the pinned baseline fingerprint. External changes never inherit existing approvals.',
          'Safe Reconciled Provider Switching: Switching providers pauses and inspects the active session (blocking if state is UNKNOWN or unconfirmed), stops the prior agent, captures current filesystem/Git state, increments attemptNumber, invalidates prior approvals, records `provider_switch_audit`, and returns the task to AWAITING_APPROVAL.',
        ],
      },
    ],
  },
  {
    id: 'chapter-d',
    code: 'Chapter D',
    title: 'Team Workspace & Multi-Agent Collaboration',
    category: 'chapters',
    availability: 'Available',
    summary:
      'Coordinate multi-developer teams with RBAC roles, centralized Git hosting, shared project knowledge, file claims, conflict detection, and strict personal privacy boundaries.',
    body: [
      {
        heading: '1. Centralized Project Authority & Personal Privacy',
        bullets: [
          'Shared across the team: Central Git repository, project-scoped tasks, shared project knowledge entries, active file claims, and authorized team activity events.',
          'Strictly private to each developer: Local Gemini CLI credentials, private chat conversations, personal agent context, and local uncommitted experiments.',
        ],
      },
      {
        heading: '2. Team Roles (Backend-Enforced RBAC)',
        bullets: [
          'Owner & Lead: Full permissions including team membership management, hosting configuration, dependency changes, Git reverts, and plan approvals.',
          'Developer: Can edit files, claim files, stage/approve routine plans, create worktrees, and publish shared knowledge. Cannot install dependencies or revert Git commits without Lead/Owner privileges.',
          'Reviewer (Read-Only): Can inspect code, plans, diffs, and history, but is blocked by the backend from approving mutating plans or creating/removing worktrees.',
        ],
      },
      {
        heading: '3. Preventing Multi-Agent File Conflicts',
        paragraphs: [
          'Before modifying shared files, claim them from the Right Inspector or Team → Overview. The Deterministic Execution Controller automatically checks both active execution file locks and teammate file claims, blocking overlapping tasks before any overwrite can happen.',
        ],
      },
    ],
  },
  {
    id: 'chapter-e',
    code: 'Chapter E',
    title: 'Git & Version Control Integration',
    category: 'chapters',
    availability: 'Available with limitations',
    summary:
      'Initialize repositories, create and switch branches, inspect diffs, commit changes, run safe inverse reverts, and understand the difference between Git Checkpoints and File Snapshots.',
    body: [
      {
        heading: '1. Git Operations in the Left Sidebar',
        steps: [
          'Open the "Git" tab in the Left Sidebar to inspect the current branch, modified files, and recent commit log.',
          'Use "Create Branch" to isolate features, enter a commit message and click "Commit Changes", or click "Safe Revert" on a commit to create a non-destructive inverse commit.',
        ],
        warning:
          'GameDev AI Workspace never performs automatic `git reset --hard` or `git push --force`. Remote push/pull authentication relies on your local Git credentials configured on your workstation (Requires external configuration or credentials).',
      },
      {
        heading: '2. Git Checkpoints vs File Recovery Snapshots',
        bullets: [
          'Non-Destructive Git Checkpoints: Pinned under `refs/gamedev-ai/checkpoints/<taskId>` using `git stash create` + `git update-ref` without touching your working tree or staging area.',
          'File Recovery Snapshots: Exact before/after content + SHA-256 hashes stored in SQLite for every file mutated by an approved task, enabling single-file or task-level rollback while preserving unrelated external edits.',
        ],
      },
    ],
  },
  {
    id: 'chapter-f',
    code: 'Chapter F',
    title: 'Project Art Direction System',
    category: 'chapters',
    availability: 'Available',
    summary:
      'Define and enforce one centralized, versioned Project Art Bible, Reference Asset Library with explicit roles & SHA-256 hashes, Persistent Character Identity, 8-category Production Profiles, deterministic Art Direction Compiler, Asset Production Contracts, and Change Impact Analysis.',
    body: [
      {
        heading: '1. Structured Project Art Bible & Mandatory Rules',
        paragraphs: [
          'Open Top Bar → Art Direction → Art Bible to author structured rules across all 7 required categories: Global Art Direction, Color & Lighting, Character Design, Environment & Props, Animation Direction, VFX Direction, and Technical Standards.',
          'Each rule is classified as Mandatory Constraint, Preferred Characteristic, Optional Stylistic Guidance, Category-Specific Constraint, or Technical Requirement. Mandatory constraints are enforced in the backend and cannot be silently overridden by an Agent, Recipe, or Production Profile.',
        ],
        warning:
          'Approving a new Art Bible version supersedes the previous version, persists a Change Impact Report under Impact & Versions, and marks older contracts as invalidated — without ever silently regenerating or overwriting existing assets.',
      },
      {
        heading: '2. Reference Asset Library & Persistent Character Identity',
        bullets: [
          'Every reference in Art Direction → Reference Library carries an explicit role (Character Identity, Art Style, Color, Composition, Motion, Material, Environment, or Shape & Silhouette) and a deterministic SHA-256 hash.',
          'Reference paths are strictly confined inside the project directory (blocking ../ traversal, absolute paths, .git/, and Library/). Preview uploads validate PNG/JPEG/WebP data URLs up to 1.5 MB.',
          'In Art Direction → Characters, bind approved front/side/back references, palette, proportions, clothing, and distinctive features to a Persistent Character Identity so Idle, Walk, Run, Attack, Jump, and Death contracts reuse the exact same approved character identity.',
        ],
      },
      {
        heading: '3. Production Profiles, Compiler & Asset Production Contracts',
        steps: [
          'Configure category rules in Art Direction → Production Profiles (all 8 categories supported: Character, Environment, Prop, 2D Animation, 2D Skeletal, 3D Animation, VFX, UI Art). Attempts to override mandatory Art Bible rules are rejected by the backend.',
          'Open Art Direction → Compiler & Contracts, select an Asset Category, Production Profile, optional Character Identity, optional Recipe, approved References, and Target Provider Capability Spec, then click Compile Production Contract.',
          'Inspect the compiled instruction package: Art Bible version, mandatory constraints, reference IDs and SHA-256 hashes, prompt instructions, validation criteria, and any unsupported requirements.',
          'Click Approve Contract as an authorized human (Owner, Lead, or Developer). Agents are blocked from self-approving contracts, references, or Art Bible versions.',
        ],
        warning:
          'If a target provider spec lacks a mandatory Art Bible capability, the compiler marks the contract BLOCKED. Standard approval is rejected unless an authorized human records an explicit Authorized Alternative note. Target provider specs remain honestly labeled UNCONFIGURED_CLOUD_SPEC with unavailable cost estimates until Global Phase 4+.',
      },
    ],
  },
  {
    id: 'chapter-h',
    code: 'Chapter H',
    title: 'Asset Production Recipes (Basic Version)',
    category: 'chapters',
    availability: 'Available',
    summary:
      'Create, version, save, and reuse repeatable Asset Production Recipes linked to an Art Bible and Production Profile while keeping approvals and historical contracts isolated.',
    body: [
      {
        heading: '1. Separation of Responsibilities',
        bullets: [
          'Project Art Bible defines HOW THE PROJECT SHOULD LOOK.',
          'Asset Production Recipe defines HOW A CATEGORY OF ASSET IS PRODUCED (prompt templates, required reference roles, generation settings, processing pipeline, validation criteria, export settings).',
          'Asset Production Contract defines HOW A SPECIFIC ASSET MUST BE PRODUCED (immutable snapshot bound to exact Art Bible, Profile, Recipe, and Reference versions).',
        ],
      },
      {
        heading: '2. Versioning & Safe Reuse',
        steps: [
          'Open Top Bar → Art Direction → Recipes to create a new Recipe (v1) or update an existing Recipe (creates v2, v3, etc.).',
          'Click Use in Compiler on any Recipe card (or pick it in Compiler & Contracts) to apply its templates and settings to a new Asset Production Contract.',
          'Review the compiled package and approve the new contract explicitly.',
        ],
        warning:
          'Reusing a Recipe always requires a fresh Asset Production Contract and explicit human approval. Updating a Recipe never silently alters previously approved contracts or assets.',
      },
    ],
  },
  {
    id: 'tutorial-1',
    code: 'Tutorial 1',
    title: 'Connect a Unity Project & Ask the Agent to Analyze It',
    category: 'tutorials',
    availability: 'Available',
    summary: 'Step-by-step walkthrough from registering a Unity project to receiving a context-aware architectural review from Gemini Agent.',
    body: [
      {
        heading: 'Prerequisites',
        bullets: [
          'GameDev AI Workspace is open (Electron Desktop for a real Unity folder on disk, or Browser Preview for the built-in Unity sample project).',
          'For live AI responses on Desktop: `@google/gemini-cli` is installed and authenticated via terminal.',
        ],
      },
      {
        heading: 'Step-by-Step Instructions',
        steps: [
          'Click "Register Project" in the Top Bar. Select your Unity project folder (containing Assets/ and ProjectSettings/) or register a sample project, then confirm.',
          'Verify the Top Bar breadcrumb now displays your project name, Unity version, and Git branch.',
          'In the Left Sidebar (Explorer tab), expand Assets/Scripts and click a C# script (e.g. PlayerMovementController.cs) to open it in the Editor.',
          'In the Right Inspector, click "Attach to Chat" to bind the active script to your agent context and switch automatically to the Gemini Agent view.',
          'In the Gemini Agent prompt box, type: "Analyze this script for physics determinism issues and explain any risks before proposing changes." Press Send.',
        ],
      },
      {
        heading: 'Expected Results & Warnings',
        paragraphs: [
          'Expected Result: The agent responds with a structured analysis referencing your attached file path. Zero project files are modified during analysis.',
        ],
        warning:
          'If Gemini CLI is not installed or authenticated, the agent status banner will report the missing binary/login clearly instead of fabricating a response.',
      },
      {
        heading: 'Common Mistakes & Fixes',
        bullets: [
          'Forgetting to attach target files: Click the file chips above the prompt input so the agent receives exact source lines instead of guessing.',
          'Selecting a subfolder instead of the Unity root: Register the folder containing both Assets/ and ProjectSettings/ so Unity version detection and Packages/manifest.json tracking work.',
        ],
      },
      {
        heading: 'Success Checklist',
        checklist: [
          'Project appears in Left Sidebar → Projects with Unity version detected.',
          'Target C# file opens cleanly in the Code Editor.',
          'Agent analysis references the real file without modifying disk state.',
        ],
      },
    ],
  },
  {
    id: 'tutorial-2',
    code: 'Tutorial 2',
    title: 'Implement a Gameplay Feature with Approval & Verification',
    category: 'tutorials',
    availability: 'Available',
    summary: 'Run a full Controlled or Strict Deterministic task from structured specification to post-task SHA-256 verification.',
    body: [
      {
        heading: 'Prerequisites',
        bullets: [
          'An active project is selected.',
          'Your active team member role is Owner, Lead, or Developer (Reviewers are read-only).',
        ],
      },
      {
        heading: 'Step-by-Step Instructions',
        steps: [
          'Click "Execution" in the Top Bar to open the Deterministic Agent Execution Framework.',
          'In the Execution header, select "Strict Deterministic" (or "Controlled Mode") in the Execution Mode toggle.',
          'Click "New Structured Task". Confirm Execution Provider is set to "Native Agent Bridge (Local Gemini CLI)".',
          'Fill in Task Objective, Fixed Seed (e.g. 1337), Operation Type (`file_create` or `file_modify`), Target File Path (e.g. `Assets/Scripts/Movement/DashTuningConfig.cs`), and Proposed File Content.',
          'Click "Validate & Stage Plan". The backend validates path boundaries, RBAC permissions, and file locks, captures the project fingerprint, and transitions the task to `AWAITING_APPROVAL`.',
          'Inspect the Planned Steps and Target Files, then click "Approve Plan". The task transitions to `EXECUTING`.',
          'Click "Execute Approved Steps". The backend writes the file, records a pre-change snapshot, runs post-task verification checks (file existence, SHA-256 match, zero unexpected changes), and transitions to `COMPLETED`.',
        ],
      },
      {
        heading: 'Important Warnings & Approval Points',
        warning:
          'If you enable a sensitive operation (such as `config_change` or `file_delete`), you must also tick its explicit sensitive-approval checkbox before execution is permitted.',
      },
      {
        heading: 'Common Mistakes & Fixes',
        bullets: [
          'Trying to execute while in AWAITING_APPROVAL: Always click "Approve Plan" first; the backend rejects unapproved execution calls.',
          'Editing a target file in another tab after approval: The fingerprint drift check will pause the task in `BLOCKED`. Use "Revalidate & Rebaseline" to review and re-approve safely.',
        ],
      },
      {
        heading: 'Success Checklist',
        checklist: [
          'Task reached COMPLETED state.',
          'Verification & Diffs tab shows all checks PASSED with matching SHA-256 hash.',
          'New or modified file is visible in the Explorer and Code Editor.',
        ],
      },
    ],
  },
  {
    id: 'tutorial-3',
    code: 'Tutorial 3',
    title: 'Review an Execution Plan & Safely Approve File Modifications',
    category: 'tutorials',
    availability: 'Available',
    summary: 'Audit planned operations, verify provider trust level, inspect diffs, and safely approve or reject changes.',
    body: [
      {
        heading: 'Prerequisites',
        bullets: [
          'At least one task is in `AWAITING_APPROVAL` (Execution view) or one batch is pending in the `Approvals` view.',
        ],
      },
      {
        heading: 'Step-by-Step Instructions',
        steps: [
          'In Execution → Plan & Live Execution, verify the Execution Provider badge reads `native_gemini` with `approvalEnforcementLevel: FULL`.',
          'Check the Base Git Commit and Project Fingerprint hash to ensure the plan matches your current branch.',
          'Inspect every Planned Step: verify Operation Type, Tool Name, Target Path (no path traversal outside the project), and whether a Sensitive Double-Approval gate is flagged.',
          'For chat-staged changes, switch to Top Bar → Approvals to inspect line-by-line unified diffs before clicking Approve or Reject.',
          'Click "Approve Plan" only when every target path and change matches your intent; otherwise click "Reject Plan" with a reason.',
        ],
      },
      {
        heading: 'Important Warnings',
        warning:
          'Modifying any step of an already-approved plan automatically invalidates its cryptographic plan hash and requires fresh user approval.',
      },
      {
        heading: 'Success Checklist',
        checklist: [
          'Confirmed target file paths stay inside project root.',
          'Checked sensitive-operation warnings explicitly.',
          'Verified decision is recorded in Execution History and Bottom Panel → Activity.',
        ],
      },
    ],
  },
  {
    id: 'tutorial-4',
    code: 'Tutorial 4',
    title: 'Recover from an Unsuccessful Agent Operation',
    category: 'tutorials',
    availability: 'Available',
    summary: 'Safely roll back a failed, blocked, or undesired agent task without losing unrelated user or teammate edits.',
    body: [
      {
        heading: 'Prerequisites',
        bullets: [
          'A previously executed task exists in Execution History (or file snapshots exist in Bottom Panel → Recovery).',
        ],
      },
      {
        heading: 'Step-by-Step Instructions',
        steps: [
          'Open Top Bar → Execution and select the task from Execution History (or inspect the active task in `ROLLBACK_REQUIRED`, `VERIFICATION_FAILED`, or `COMPLETED`).',
          'Switch to "Verification & Diffs" to confirm which files the task created or modified.',
          'Click "Rollback Task". The backend compares each modified file\'s current SHA-256 against the task\'s post-execution SHA-256.',
          'Files untouched since the task ran are cleanly restored (or deleted if newly created by the task). Any file you edited afterward is automatically preserved and listed in the rollback summary.',
          'For single-file recovery outside the Execution view, open Bottom Panel → Recovery and click "Restore" on any individual file snapshot.',
        ],
      },
      {
        heading: 'Common Mistakes & Fixes',
        bullets: [
          'Expecting rollback to overwrite later manual edits: By design, GameDev AI Workspace preserves externally modified files so you never lose work; inspect the rollback notice to see any preserved paths.',
        ],
      },
      {
        heading: 'Success Checklist',
        checklist: [
          'Target agent changes reverted cleanly.',
          'Unrelated user edits remained intact.',
          'Rollback action logged in Activity & Provider Events.',
        ],
      },
    ],
  },
  {
    id: 'tutorial-5',
    code: 'Tutorial 5',
    title: 'Collaborate with Another Team Member on the Same Project',
    category: 'tutorials',
    availability: 'Available',
    summary: 'Set up team members with RBAC roles, claim shared scripts, share architectural knowledge, and detect conflicts before merging.',
    body: [
      {
        heading: 'Prerequisites',
        bullets: [
          'An active project is open in GameDev AI Workspace.',
        ],
      },
      {
        heading: 'Step-by-Step Instructions',
        steps: [
          'Click "Team" in the Top Bar to open the Team Workspace.',
          'In Team → Members, add a teammate with their role (Owner, Lead, Developer, or Reviewer) and personal agent name.',
          'Switch to Team → Shared Knowledge and add an architectural decision (e.g., "Movement uses fixed-step 60Hz accumulation") and click Pin so team Gemini CLI sessions receive it as shared context.',
          'Open a shared script in the Editor and toggle "Claim File" in the Right Inspector. Your claim is immediately visible across the team.',
          'If a second member/agent attempts to stage an Execution task modifying that claimed file, the backend detects the overlap and blocks the task automatically with a clear conflict explanation.',
          'On Electron Desktop with Git, open Execution → Providers & Worktrees to create separate Git Worktrees per concurrent branch so teammates and agents do not clobber the main working tree.',
        ],
      },
      {
        heading: 'Important Privacy & Git Warnings',
        warning:
          'Git remains the single source of truth for shared project files; shared knowledge sync is separate from Git sync. Personal conversations and Gemini credentials are never shared with teammates.',
      },
      {
        heading: 'Success Checklist',
        checklist: [
          'Team members and RBAC roles configured.',
          'Shared knowledge pinned and visible in Team → Shared Knowledge.',
          'Conflicting file claims or concurrent locks blocked unsafe edits.',
        ],
      },
    ],
  },
  {
    id: 'tutorial-6',
    code: 'Tutorial 6',
    title: 'Create a Project Art Bible & Add Character References',
    category: 'tutorials',
    availability: 'Available',
    summary:
      'Set up an approved Project Art Bible v1, register and approve a Character Identity turnaround reference with SHA-256 verification, and create a Persistent Character Identity profile.',
    body: [
      {
        heading: 'Prerequisites',
        bullets: [
          'An active project is open in GameDev AI Workspace.',
          'Active team member role is Owner, Lead, or Developer (Reviewers are read-only).',
        ],
      },
      {
        heading: 'Step-by-Step Instructions',
        steps: [
          'Click "Art Direction" in the Top Bar to open the Project Art Direction workspace.',
          'On the "Art Bible" sub-tab, customize the 7 categories and review mandatory rules (e.g., transparent_background, palette_adherence), then click "Save New Draft Version".',
          'In the Version History column, click "Approve Version" on v1 and confirm the header displays "Approved Art Bible: v1".',
          'Switch to "Reference Library", enter a Title, choose Role "Character Identity Reference" and Kind "Character Turnaround", enter a project-relative path (e.g., Assets/Art/References/WardenKael_Front.png), optionally attach a PNG/JPEG/WebP preview, and click "Register Reference".',
          'Click "Approve" on the new reference card and inspect its generated SHA-256 hash.',
          'Switch to "Characters", enter "Warden Kael", link the approved reference(s), fill in proportions, clothing, palette, and distinctive features, and click "Save Character Profile".',
        ],
      },
      {
        heading: 'Warnings & Common Mistakes',
        warning:
          'Compiling contracts before approving an Art Bible version is blocked by the backend. Paths outside the project root (such as ../outside.png) are rejected immediately.',
        bullets: [
          'Reference missing in Character selector: Make sure you clicked Approve on the reference card first.',
          'Permission denied: Switch active member from Reviewer to Developer, Lead, or Owner.',
        ],
      },
      {
        heading: 'Success Checklist',
        checklist: [
          'Art Bible v1 saved and explicitly approved.',
          'Character reference registered with explicit role, SHA-256 hash, and approved status.',
          'Persistent Character Identity profile saved for reuse across animation contracts.',
        ],
      },
    ],
  },
  {
    id: 'tutorial-11',
    code: 'Tutorial 11',
    title: 'Reuse an Existing Recipe for a New Asset',
    category: 'tutorials',
    availability: 'Available',
    summary:
      'Create a versioned Asset Production Recipe, compile and approve a contract from v1, update the Recipe to v2, and confirm prior contracts stay immutable while new contracts require fresh approval.',
    body: [
      {
        heading: 'Prerequisites',
        bullets: [
          'An approved Project Art Bible exists (see Tutorial 6).',
          'At least one Production Profile and approved Reference Asset exist.',
        ],
      },
      {
        heading: 'Step-by-Step Instructions',
        steps: [
          'Open Top Bar → Art Direction → Recipes and save a new Recipe (v1) bound to your 2D Animation Production profile.',
          'Click "Use in Compiler" on the Recipe card to load it into Compiler & Contracts.',
          'Select your Character Identity profile, choose Target Provider Spec "Standard 2D Cloud Image/Sprite Spec (Unconfigured)", and click "Compile Production Contract".',
          'Inspect the compiled package (Art Bible version, Recipe version, mandatory constraints, reference SHA-256 hashes, unavailable cost notice) and click "Approve Contract".',
          'Return to Recipes, modify FPS or settings, save as v2, and compile a second asset using Recipe v2.',
        ],
      },
      {
        heading: 'Warnings & Common Mistakes',
        warning:
          'Selecting a provider spec missing a mandatory constraint marks the contract BLOCKED and requires an explicit Authorized Alternative note before approval. No paid cloud jobs are submitted in Phase 3.',
        bullets: [
          'Expecting Recipe v2 to auto-update earlier assets: Previously approved contracts stay pinned to Recipe v1 for lineage integrity.',
          'Attempting to override a mandatory Art Bible rule: Backend rejects overrides; approve a new Art Bible version instead.',
        ],
      },
      {
        heading: 'Success Checklist',
        checklist: [
          'Recipe v1 created and compiled into an approved Asset Production Contract.',
          'Recipe updated to v2 without modifying the v1 contract.',
          'Second contract compiled from Recipe v2 entered awaiting_approval requiring fresh sign-off.',
        ],
      },
    ],
  },
  {
    id: 'chapter-g',
    code: 'Chapter G',
    title: 'Animation Art Studio (2D Frame, 2D Skeletal & 3D Character Active)',
    category: 'chapters',
    availability: 'Available with limitations',
    summary:
      'Create contract-bound 2D Frame-by-Frame, 2D Skeletal, and 3D Character animations with explicit human job approval, deterministic local processing/rig authoring, interactive 2D/3D Canvas viewports, immutable keyframe & root-motion revisions, explicit 3D retargeting checks, and zero-cost Operation Replay. VFX & Environment remains Planned / Not yet implemented.',
    body: [
      {
        heading: '1. Four Animation Categories & Real Availability',
        bullets: [
          '2D Frame-by-Frame (Available with limitations): Active end-to-end with presets (idle, walk, run, attack, jump, fall, hit, death, interaction, custom), local RGBA PNG processing, spritesheet packing, metadata JSON, timeline review, frame revision, and operation replay.',
          '2D Skeletal Animation (Available with limitations): Active end-to-end with layered RGBA PNG character parts, acyclic bone hierarchy, joint rotation limits, interactive 2D Canvas bone-overlay player, immutable keyframe & layer motion editor, and local_skeletal_2d_authoring. Raster-only cloud providers (gemini_cloud_image) are truthfully blocked from producing skeletal rig data.',
          '3D Character Animation (Available with limitations): Active end-to-end with deterministic Text-to-Motion presets, Unity Humanoid (15 required Mecanim bones) and Generic (quadruped) skeletons, Root Motion modes (in_place, apply_root_motion, bake_into_pose), interactive Canvas 3D forward-kinematics orbit viewport, immutable 3D keyframe & root-motion revisions, and explicit skeleton retargeting checks via local_motion_3d_authoring ($0 cloud cost). Reference-Video-to-Motion and cloud 3D motion remain blocked until a verified external 3D API & credentials are configured; native binary .fbx is NEVER fabricated.',
          'VFX & Environment Animation (Planned / Not yet implemented — Global Phase 7): Represented in UI/API; backend returns 501 ANIMATION_TYPE_NOT_IMPLEMENTED.',
        ],
      },
      {
        heading: '2. 2D Frame-by-Frame Review, Revision & Operation Replay',
        bullets: [
          'Interactive Timeline Player: Play/Pause, Prev/Next frame, Loop toggle, Zoom (1x–4x), Alpha Checkerboard grid, and a Preview-only FPS slider that never mutates source files.',
          'Side-by-Side Comparison: Compare any two revisions with dimensions, FPS, Art Bible version, and Spritesheet SHA-256.',
          'Frame-Level Revision: Nudges or tints a single frame into a new immutable revision while preserving previous revisions and immutable raw provider outputs.',
          'Operation Replay: Re-runs deterministic local PNG resizing, chroma-key alpha cleanup, and spritesheet packing directly from preserved raw outputs with $0 cloud cost.',
        ],
      },
      {
        heading: '3. 2D Skeletal Canvas Player, Bone Hierarchy & Keyframe Motion Editor',
        bullets: [
          'Interactive 2D Skeletal Canvas Player: Evaluates forward kinematics across layered character part PNGs with Play/Pause, Loop toggle, Zoom (1x–4x), Alpha Grid, continuous time scrubber, and toggleable Bone & Joint Overlay.',
          'Bone Hierarchy & Layer Inspectors: Inspect parent-child bones, bone lengths, joint rotation constraints, and per-layer bone bindings, Z-order, and visibility.',
          'Immutable Keyframe Motion Editor: Edit bone rotation/offset keyframes or layer Z-order/visibility and save into a new immutable revision (rev 2, rev 3, ...) with automatic re-validation while preserving earlier revisions.',
        ],
      },
      {
        heading: '4. 3D Character Orbit Viewport, Keyframe Revision & Explicit Retargeting',
        bullets: [
          'Interactive 3D Orbit Viewport: Evaluates Unity intrinsic Z-X-Y forward kinematics on Canvas with mouse-drag Yaw/Pitch orbit, wheel/slider Zoom, Reset View, Y=0 ground grid, root-motion XZ trail, clickable 3D joints, and live world coordinates. Preview camera controls never mutate source assets.',
          'Immutable 3D Keyframe & Root-Motion Editor: Edit FPS, Loop, Root Motion mode, bone Euler rotations (rotX/rotY/rotZ), or root position offsets into a brand-new immutable revision while preserving earlier revisions.',
          'Explicit Retargeting Compatibility Check: Never assumes arbitrary motion fits every skeleton; tests compatibility against Humanoid or Generic target rigs, records mapped/unmapped bones in retargetingReport, and re-runs all 7 char3d_* checks.',
        ],
      },
    ],
  },
  {
    id: 'chapter-i',
    code: 'Chapter I',
    title: 'Visual Consistency Validator',
    category: 'chapters',
    availability: 'Available',
    summary:
      'Evaluate real PNG files, structured 2D skeletal rigs, and structured 3D character skeletons/clips on disk against the approved Art Bible, technical standards, reference silhouette IoU, skeletal topology, Unity Humanoid mapping, retargeting compatibility, and root motion consistency.',
    body: [
      {
        heading: '1. Evidence-Backed Technical, Visual, Animation, 2D Skeletal & 3D Character Checks',
        bullets: [
          'Technical Checks: File integrity, resolution, alpha transparency, frame count, spritesheet integrity, FPS metadata, and naming convention.',
          'Visual Checks: RGB palette distance vs Art Bible hex colors, silhouette IoU vs approved Reference PNG, plus subjective lighting/style criteria.',
          'Animation Checks: Cross-frame ground baseline alignment, bounding-box scale stability, corrupted/duplicate frame detection, and loop continuity.',
          '2D Skeletal Checks: Structured rig/clip presence (never raster-only), acyclic bone topology (catches cycles/orphans), layer-to-bone PNG integrity, keyframe bone/joint constraint validation, Unity com.unity.2d.animation metadata, and subjective motion naturalness.',
          '3D Character Checks (7 char3d_* criteria): char3d_structured_data_present, char3d_skeleton_topology_acyclic, char3d_unity_rig_and_humanoid_mapping (15 required Unity Humanoid bones), char3d_retargeting_compatibility, char3d_root_motion_consistency, char3d_export_format_truthfulness (nativeFbxFabricated === false), and char3d_motion_naturalness_subjective (always UNVERIFIED).',
        ],
      },
      {
        heading: '2. Truthful Statuses & Hard Approval Blocking',
        bullets: [
          'PASS / WARNING / FAIL / NOT_APPLICABLE / UNVERIFIED are explicitly distinguished.',
          'Critical FAIL checks (including bone cycles, missing Humanoid bones, retargeting mismatches, or root-motion drift) set canApprove = false and block human approval on the backend (VALIDATION_REQUIRED_OR_BLOCKED).',
          'Subjective checks (lighting mood, stylistic nuance, 2D/3D motion naturalness) are always marked UNVERIFIED with requiresHumanReview = true — never fabricated as PASS.',
        ],
      },
    ],
  },
  {
    id: 'chapter-j',
    code: 'Chapter J',
    title: 'Complete Asset Lineage & Version History',
    category: 'chapters',
    availability: 'Available',
    summary:
      'Inspect and export immutable production lineage (schema 1.2.0-phase6) from Art Bible, References, Profile, Recipe, and Contract through Generation Job, Processing Operations, 2D Skeletal & 3D Character Motion Metadata, Validation Runs, Human Review, Unity Imports, and Git Checkpoints.',
    body: [
      {
        heading: '1. Immutable Lineage Chain & Privacy Redaction',
        bullets: [
          'Every revision retains its Art Bible version, Reference SHA-256 hashes, Profile/Recipe/Contract versions, Provider/Model metadata, Provenance source, Processing Operation hashes (including replayedFromOperationId), 2D Skeletal rigHash/clipHash, 3D Character motion3dData (skeletonHash, clipHash, rigType, rootMotionMode, retargetingCompatible, nativeFbxFabricated: false), Validation Runs, Review/Approval, Unity Imports, and Git checkpoint ref/hash.',
          'Creating a new frame revision, skeletal motion revision, 3D keyframe/retarget revision, or replayed revision never erases the prior revision lineage.',
          'Export Manifest (.json) downloads a complete JSON record with private prompts, credentials, and personal agent context redacted.',
        ],
      },
    ],
  },
  {
    id: 'chapter-k',
    code: 'Chapter K',
    title: 'Unity Integration (2D Frame, 2D Skeletal & 3D Character Active)',
    category: 'chapters',
    availability: 'Available with limitations',
    summary:
      'Stage, approve, validate, and selectively roll back 2D sprite, 2D skeletal, and 3D Humanoid/Generic character imports into Unity with pre-import binary backups, Git checkpoints, bone-curve AnimationClip YAML, Avatar setup metadata, and zero fabricated .fbx files.',
    body: [
      {
        heading: '1. Safe Unity 2D, 2D Skeletal & 3D Character Import Workflow',
        steps: [
          'Only human-approved revisions passing mandatory Visual Consistency Validation can be planned.',
          'Plan Unity Import inspects every target file (create vs overwrite), import configuration, required Unity packages, and — for 3D Character — Humanoid (animationType=3) vs Generic (animationType=2) Avatar settings and explicit FBX non-fabrication disclosure without writing to disk.',
          'Approve & Execute Import enforces explicit overwrite confirmation when existing files would be replaced, writes binary pre-import backups and a non-destructive Git checkpoint, writes verified artifacts (for 3D Character: _Skeleton3D.json, _MotionClip3D.json, _Motion3D.anim Unity YAML 3D bone curves, _Unity3DAvatarSetup.json, and optional _preview_turntable.png), and runs 4 post-import disk checks (explicitly verifying zero .fbx files were fabricated).',
          'Selective Rollback restores overwritten originals, removes untouched new files, and preserves any post-import external edits.',
        ],
        warning:
          '2D Skeletal export targets Unity official com.unity.2d.animation only. 3D Character export outputs verified Unity YAML .anim + Avatar setup JSON and NEVER fabricates binary .fbx files. VFX & Environment Unity importer is Planned / Not yet implemented (Global Phase 7).',
      },
    ],
  },
  {
    id: 'chapter-l',
    code: 'Chapter L',
    title: 'Cloud Providers, Costs & Security',
    category: 'chapters',
    availability: 'Requires external configuration or credentials',
    summary:
      'Manage cloud generation provider availability, server-side GEMINI_API_KEY configuration, truthful capability gating (raster vs 2D rig vs 3D motion vs Reference-Video-to-Motion), per-job/project/user cost limits, idempotency deduplication, cancellation semantics, and RBAC approval gates.',
    body: [
      {
        heading: '1. Provider Registry & Credential Security',
        bullets: [
          'Gemini Cloud Image (gemini_cloud_image): Reads GEMINI_API_KEY exclusively on the server process. Reports BLOCKED_BY_MISSING_CREDENTIALS if unset. Explicitly declares supportsStructuredSkeletalRig: false, supportsStructured3DMotion: false, and supportsReferenceVideoToMotion: false.',
          'Local Deterministic 2D Skeletal & 3D Motion Authoring (local_skeletal_2d_authoring, local_motion_3d_authoring): Local structured authoring providers ($0 cloud cost; native binary .fbx export and Reference-Video-to-Motion remain false and honestly disclosed).',
          'Local Test Fixtures (local_test_fixture_2d, local_test_fixture_3d): Clearly labeled NON_PRODUCTION_TEST_FIXTURE for deterministic 2D and 3D defect testing; never presented as real cloud generation.',
          'Planned Cloud 3D Motion Provider (planned_3d_motion_cloud): Honestly marked BLOCKED_BY_MISSING_CREDENTIALS until a verified external 3D motion API and credentials are configured.',
          'Cost Limits, Deduplication & Cancellation: Per-job limit, project budget limit, and optional user quota block over-budget jobs with COST_LIMIT_REACHED before submission; duplicate idempotency keys deduplicate; cancellation distinguishes local_cancelled vs confirmed_remote_cancelled.',
        ],
      },
    ],
  },
  {
    id: 'tutorial-7',
    code: 'Tutorial 7',
    title: 'Generate a Consistent 2D Character Animation Using Art Direction',
    category: 'tutorials',
    availability: 'Available with limitations',
    summary:
      'Bind a 2D Frame-by-Frame task to an approved Art Direction Contract, stage a job, approve execution explicitly, and inspect the processed Revision 1.',
    body: [
      {
        heading: 'Step-by-Step Instructions',
        steps: [
          'Open Top Bar → Animation Studio → Dashboard and create an Animation Project linked to Assets/Art/Animations/Hero.',
          'Switch to Create & Jobs, select your Animation Project and an Approved Art Direction Contract.',
          'Choose 2D Frame-by-Frame, Preset WALK, 6 frames, 12 FPS, 64x64, Loop enabled, and select either gemini_cloud_image (requires server GEMINI_API_KEY) or the clearly badged local_test_fixture_2d adapter.',
          'Click Stage Animation Task, review the job in AWAITING_APPROVAL, and click Approve & Execute.',
        ],
        checklist: [
          'Job stayed in AWAITING_APPROVAL until explicit human click.',
          'Revision 1 processed locally with spritesheet SHA-256 and validation run.',
        ],
      },
    ],
  },
  {
    id: 'tutorial-8',
    code: 'Tutorial 8',
    title: 'Review and Correct a Generated Animation',
    category: 'tutorials',
    availability: 'Available',
    summary:
      'Inspect Visual Consistency Validation evidence, review frames in the Timeline Player, create an immutable Frame-Level Revision, compare revisions side-by-side, and approve Revision 2.',
    body: [
      {
        heading: 'Step-by-Step Instructions',
        steps: [
          'Open Animation Studio → Consistency Validation, select Revision 1, and click Run Visual Consistency Validation.',
          'Switch to Review & Timeline, scrub frames with Play/Pause, Zoom, and Alpha Grid.',
          'Select a frame needing adjustment, apply a Frame-Level Revision (e.g., Offset Y = -2) to create Revision 2 without altering Revision 1.',
          'Use Compare With to inspect Revision 2 alongside Revision 1, verify canApprove = true, and click Approve Version.',
        ],
        checklist: [
          'Subjective checks recognized as UNVERIFIED requiring human sign-off.',
          'Revision 2 created immutably and approved.',
        ],
      },
    ],
  },
  {
    id: 'tutorial-9',
    code: 'Tutorial 9',
    title: 'Export and Import an Animation into Unity',
    category: 'tutorials',
    availability: 'Available',
    summary:
      'Plan a safe Unity 2D import, inspect files and overwrite warnings, execute with pre-import backups and 4-check validation, and verify selective rollback.',
    body: [
      {
        heading: 'Step-by-Step Instructions',
        steps: [
          'Open Animation Studio → Unity 2D Export, select your human-approved revision, configure destination folder, PPU, FilterMode, FPS, and click Plan Unity 2D Import.',
          'Inspect proposed files and sprite slices; check overwrite confirmation if existing Unity files would be replaced.',
          'Click Approve & Execute Import and verify all 4 Post-Import Validation checks pass.',
          'Optionally click Selective Rollback Import to verify original files restore cleanly while external edits remain untouched.',
        ],
        checklist: [
          'Spritesheet, TextureImporter .meta, frames, _Clip.anim, and _AnimationData.json verified on disk.',
          'Selective rollback preserves post-import external edits.',
        ],
      },
    ],
  },
  {
    id: 'tutorial-10',
    code: 'Tutorial 10',
    title: 'Track an Asset from Generation Through Processing, Approval & Unity Import',
    category: 'tutorials',
    availability: 'Available',
    summary:
      'Inspect immutable lineage across multiple revisions and export a privacy-redacted Asset Lineage Manifest JSON.',
    body: [
      {
        heading: 'Step-by-Step Instructions',
        steps: [
          'Open Animation Studio → Lineage & History and select Revision 2.',
          'Verify Art Bible version, Reference SHA-256 hashes, Profile/Recipe/Contract, Generation Job, Processing Operations, Validation Runs, Review, Unity Import files, and Git Checkpoint hash.',
          'Switch to Revision 1 to confirm earlier lineage remained intact, then click Export Manifest (.json).',
        ],
        checklist: [
          'Both Revision 1 and Revision 2 lineage chains verified.',
          'Exported JSON manifest redacts private prompts and credentials.',
        ],
      },
    ],
  },
  {
    id: 'tutorial-12',
    code: 'Tutorial 12',
    title: 'Replay Local Processing Without Repeating Cloud Generation',
    category: 'tutorials',
    availability: 'Available',
    summary:
      'Re-run deterministic PNG resizing, chroma-key alpha cleanup, FPS metadata updates, and spritesheet packing directly from preserved raw files at $0 cloud cost.',
    body: [
      {
        heading: 'Step-by-Step Instructions',
        steps: [
          'Open Animation Studio → Review & Timeline and select any processed revision.',
          'In Operation Replay (No Cloud Re-Generation), set new target dimensions/FPS (e.g., 96x96 @ 15 FPS) and click Replay Local Processing Pipeline.',
          'Verify in Lineage & History that the new revision links replayedFromOperationId while Generation Job count stays unchanged.',
        ],
        checklist: [
          'New revision generated locally with $0 additional cloud cost.',
          'replayedFromOperationId recorded and raw files preserved untouched.',
        ],
      },
    ],
  },
  {
    id: 'roadmap-p56',
    code: 'Global Phase 7',
    title: 'Remaining Planned Subsystems (Not Yet Implemented)',
    category: 'roadmap',
    availability: 'Planned / Not yet implemented',
    summary:
      'Honest roadmap status for upcoming Global Phase 7. None of these features are active in v1.8.0-phase6.',
    body: [
      {
        heading: 'Upcoming Global Phase (Strictly Gated)',
        bullets: [
          'VFX & Environment Animation Module (Flipbooks, Textures, Shaders, Unity Particle System Export): Planned / Not yet implemented — Global Phase 7.',
          'Advanced Organization Recipe Library, Cross-Category Recipe Composition & Cost Analytics: Planned / Not yet implemented — Global Phase 7.',
        ],
      },
    ],
  },
];

function availabilityBadgeClass(status: FeatureAvailabilityLabel): string {
  switch (status) {
    case 'Available':
      return 'text-emerald-300 bg-emerald-950/60 border-emerald-800/70';
    case 'Available with limitations':
      return 'text-amber-300 bg-amber-950/60 border-amber-800/70';
    case 'Requires external configuration or credentials':
      return 'text-blue-300 bg-blue-950/60 border-blue-800/70';
    default:
      return 'text-slate-300 bg-[#19202e] border-[#2d374b]';
  }
}

function buildMarkdownExport(): string {
  const lines: string[] = [
    `# GameDev AI Workspace — Operational User Guide (${GUIDE_VERSION})`,
    '',
    '> Exported directly from the in-app Help & Documentation workspace.',
    '> Documents only verified, implemented behavior; planned roadmap phases are explicitly marked.',
    '',
  ];
  for (const sec of GUIDE_SECTIONS) {
    lines.push(`## ${sec.code}: ${sec.title}`);
    lines.push(`**Status:** ${sec.availability}`);
    lines.push('');
    lines.push(sec.summary);
    lines.push('');
    for (const block of sec.body) {
      lines.push(`### ${block.heading}`);
      for (const p of block.paragraphs ?? []) {
        lines.push(p);
        lines.push('');
      }
      if (block.steps) {
        block.steps.forEach((s, idx) => lines.push(`${idx + 1}. ${s}`));
        lines.push('');
      }
      if (block.bullets) {
        block.bullets.forEach((b) => lines.push(`- ${b}`));
        lines.push('');
      }
      if (block.warning) {
        lines.push(`> **Warning:** ${block.warning}`);
        lines.push('');
      }
      if (block.checklist) {
        block.checklist.forEach((c) => lines.push(`- [ ] ${c}`));
        lines.push('');
      }
    }
  }
  return lines.join('\n');
}

interface HelpDocumentationWorkspaceProps {
  initialTopicId?: string | null;
}

export function HelpDocumentationWorkspace({ initialTopicId }: HelpDocumentationWorkspaceProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [activeId, setActiveId] = useState<string>(initialTopicId || 'chapter-a');

  useEffect(() => {
    if (initialTopicId && GUIDE_SECTIONS.some((s) => s.id === initialTopicId)) {
      setActiveId(initialTopicId);
    }
  }, [initialTopicId]);

  const filteredSections = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return GUIDE_SECTIONS;
    return GUIDE_SECTIONS.filter((sec) => {
      if (
        sec.title.toLowerCase().includes(q) ||
        sec.code.toLowerCase().includes(q) ||
        sec.summary.toLowerCase().includes(q) ||
        sec.availability.toLowerCase().includes(q)
      ) {
        return true;
      }
      return sec.body.some(
        (b) =>
          b.heading.toLowerCase().includes(q) ||
          (b.paragraphs ?? []).some((p) => p.toLowerCase().includes(q)) ||
          (b.steps ?? []).some((s) => s.toLowerCase().includes(q)) ||
          (b.bullets ?? []).some((item) => item.toLowerCase().includes(q)) ||
          (b.warning ?? '').toLowerCase().includes(q),
      );
    });
  }, [searchQuery]);

  const activeSection = useMemo(() => {
    return (
      filteredSections.find((s) => s.id === activeId) ??
      GUIDE_SECTIONS.find((s) => s.id === activeId) ??
      filteredSections[0] ??
      GUIDE_SECTIONS[0]
    );
  }, [filteredSections, activeId]);

  const handleExportMarkdown = () => {
    const md = buildMarkdownExport();
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `GameDev-AI-Workspace-User-Guide-${GUIDE_VERSION}.md`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handlePrintPdf = () => {
    window.print();
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-[#0e1116] overflow-hidden">
      {/* Header */}
      <div className="px-4 py-2.5 bg-[#141821] border-b border-[#252d3d] flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <BookOpen className="w-4 h-4 text-blue-400 shrink-0" aria-hidden="true" />
          <h2 className="text-xs font-semibold text-slate-100">Help &amp; Operational User Guide</h2>
          <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-[#0e1116] border border-[#252d3d] text-slate-400">
            {GUIDE_VERSION}
          </span>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" aria-hidden="true" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search chapters & tutorials..."
              aria-label="Search User Guide"
              className="pl-8 pr-2.5 py-1 text-xs bg-[#0e1116] border border-[#252d3d] rounded text-slate-100 placeholder:text-slate-500 w-56 focus:border-blue-500 focus:outline-none"
            />
          </div>

          <button
            type="button"
            onClick={handleExportMarkdown}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs text-slate-200 bg-[#19202e] hover:bg-[#232d40] border border-[#252d3d] rounded transition-colors"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            Export .md
          </button>

          <button
            type="button"
            onClick={handlePrintPdf}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs text-slate-200 bg-[#19202e] hover:bg-[#232d40] border border-[#252d3d] rounded transition-colors"
          >
            <Printer className="w-3.5 h-3.5" aria-hidden="true" />
            Print / PDF
          </button>
        </div>
      </div>

      {/* Honest Documentation Banner */}
      <div className="px-4 py-1.5 bg-[#121722] border-b border-[#252d3d] flex items-center gap-2 text-[11px] text-slate-400 shrink-0">
        <Info className="w-3.5 h-3.5 text-blue-400 shrink-0" aria-hidden="true" />
        <span>
          Standalone guide source: <span className="font-mono text-slate-300">docs/USER_GUIDE.md</span>. Every feature is labeled with its real current availability.
        </span>
      </div>

      {/* Two-Column Guide Reader */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* Table of Contents */}
        <aside className="w-64 shrink-0 border-r border-[#252d3d] bg-[#11151e] overflow-y-auto p-3 space-y-4">
          {(['chapters', 'tutorials', 'roadmap'] as const).map((group) => {
            const items = filteredSections.filter((s) => s.category === group);
            if (items.length === 0) return null;
            return (
              <div key={group} className="space-y-1">
                <div className="px-2 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                  {group === 'chapters'
                    ? 'Operational Chapters (A–L)'
                    : group === 'tutorials'
                      ? 'Practical Tutorials (1–12)'
                      : 'Planned Subsystems (Phase 7)'}
                </div>
                {items.map((item) => {
                  const selected = activeSection?.id === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setActiveId(item.id)}
                      className={`w-full text-left px-2.5 py-2 rounded border transition-colors ${
                        selected
                          ? 'bg-[#172133] border-blue-500/60 text-slate-100'
                          : 'bg-transparent border-transparent text-slate-400 hover:bg-[#161c28] hover:text-slate-200'
                      }`}
                    >
                      <div className="text-[10px] font-mono text-blue-400">{item.code}</div>
                      <div className="text-xs font-medium leading-snug mt-0.5">{item.title}</div>
                    </button>
                  );
                })}
              </div>
            );
          })}
          {filteredSections.length === 0 && (
            <p className="text-xs text-slate-500 px-2">No guide sections match "{searchQuery}".</p>
          )}
        </aside>

        {/* Active Chapter Content */}
        <article className="flex-1 overflow-y-auto p-6 space-y-5 max-w-4xl">
          {activeSection && (
            <>
              <header className="space-y-2 pb-4 border-b border-[#252d3d]">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-xs text-blue-400">{activeSection.code}</span>
                  <span
                    className={`px-2 py-0.5 text-[10px] font-mono border rounded ${availabilityBadgeClass(
                      activeSection.availability,
                    )}`}
                  >
                    {activeSection.availability}
                  </span>
                </div>
                <h1 className="text-lg font-semibold text-slate-100 tracking-tight">{activeSection.title}</h1>
                <p className="text-xs text-slate-300 leading-relaxed">{activeSection.summary}</p>
              </header>

              <div className="space-y-5">
                {activeSection.body.map((block) => (
                  <section
                    key={block.heading}
                    className="p-4 bg-[#141821] border border-[#252d3d] rounded-md space-y-3"
                  >
                    <h3 className="text-xs font-semibold text-slate-100 flex items-center gap-2">
                      <ShieldCheck className="w-3.5 h-3.5 text-blue-400 shrink-0" aria-hidden="true" />
                      {block.heading}
                    </h3>

                    {(block.paragraphs ?? []).map((p, idx) => (
                      <p key={idx} className="text-xs text-slate-300 leading-relaxed">
                        {p}
                      </p>
                    ))}

                    {block.steps && (
                      <ol className="list-decimal list-inside space-y-1.5 text-xs text-slate-200 leading-relaxed">
                        {block.steps.map((step, idx) => (
                          <li key={idx} className="pl-1">
                            {step}
                          </li>
                        ))}
                      </ol>
                    )}

                    {block.bullets && (
                      <ul className="list-disc list-inside space-y-1.5 text-xs text-slate-300 leading-relaxed">
                        {block.bullets.map((b, idx) => (
                          <li key={idx}>{b}</li>
                        ))}
                      </ul>
                    )}

                    {block.warning && (
                      <div className="p-2.5 bg-amber-950/40 border border-amber-800/60 rounded flex items-start gap-2 text-xs text-amber-200 leading-relaxed">
                        <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
                        <span>{block.warning}</span>
                      </div>
                    )}

                    {block.checklist && (
                      <div className="space-y-1.5 pt-1">
                        {block.checklist.map((item, idx) => (
                          <div key={idx} className="flex items-center gap-2 text-xs text-emerald-300">
                            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                            <span>{item}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                ))}
              </div>
            </>
          )}
        </article>
      </div>
    </div>
  );
}
