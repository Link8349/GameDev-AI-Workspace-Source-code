import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Download,
  GitBranch,
  HelpCircle,
  Info,
  LifeBuoy,
  Printer,
  Search,
  ShieldCheck,
  Terminal,
} from 'lucide-react';

import { APP_VERSION_TAG } from '../../shared/workspaceCapabilities';
import { SQLITE_MIGRATION_COUNT, SQLITE_MIGRATION_RANGE_LABEL } from '../../shared/migrationRegistry';

export type FeatureAvailabilityLabel =
  | 'Available'
  | 'Available with limitations'
  | 'Planned / Not yet implemented'
  | 'Requires external configuration or credentials';

export type GuideCategory = 'chapters' | 'tutorials' | 'reference' | 'roadmap';

export interface GuideCommandExample {
  command: string;
  explanation: string;
}

export interface GuideSection {
  id: string;
  code: string;
  title: string;
  category: GuideCategory;
  availability: FeatureAvailabilityLabel;
  summary: string;
  body: Array<{
    heading: string;
    paragraphs?: string[];
    steps?: string[];
    bullets?: string[];
    commands?: GuideCommandExample[];
    warning?: string;
    checklist?: string[];
  }>;
}

export const GUIDE_VERSION = APP_VERSION_TAG;

export const GUIDE_SECTIONS: GuideSection[] = [
  // =========================================================================
  // OPERATIONAL CHAPTERS (A – O)
  // =========================================================================
  {
    id: 'chapter-a',
    code: 'Chapter A',
    title: 'Getting Started, Installation & First Launch',
    category: 'chapters',
    availability: 'Available',
    summary:
      'Beginner-friendly walkthrough for installing and opening GameDev AI Workspace on Windows 11, understanding Desktop vs Browser Preview modes, registering your first Unity or Unreal project, and connecting Gemini CLI or Orca.',
    body: [
      {
        heading: 'A. What Is This Section & When to Use It?',
        paragraphs: [
          'Start here the very first time you open GameDev AI Workspace. This chapter explains what the app does in plain English: it is a safe game-development workspace where you browse and edit your project files, ask Gemini AI to explain or propose code changes, run Unity builds and tests, and undo mistakes using automatic safety snapshots.',
          'Nothing in your game project is ever edited, deleted, or uploaded silently. Every risky action pauses and asks for your explicit click first.',
        ],
      },
      {
        heading: 'B. Before You Start (Desktop vs Browser Preview)',
        bullets: [
          `Electron Desktop (Windows 11 / macOS / Linux — Recommended for real game projects): Runs directly on your computer with real access to your Unity/Unreal folders, local Git, Git Worktrees, local SQLite database (auto-migrated across ${SQLITE_MIGRATION_RANGE_LABEL}), local Gemini CLI, and local Unity CLI.`,
          'Windows Portable vs Installed Setup: Both builds protect your existing data. The Portable `.exe` isolates its data beside the executable; the Installed Setup `.exe` upgrades earlier versions in place while keeping your projects, chats, snapshots, and Git history intact.',
          'Browser Preview (No installation required): Runs inside your web browser using a built-in virtual Unity sample project so you can safely explore the interface. Local Windows folders, local Gemini CLI, and local Unity CLI are NOT reachable from Browser Preview.',
          'Optional External Tools on Desktop: `@google/gemini-cli` (for live AI replies), Git (for version control and worktrees), standalone Unity CLI `unity` (for Chapter N Unity builds/tests), and Orca CLI `>= 0.5.0` (optional hybrid execution provider).',
        ],
      },
      {
        heading: 'C. Step-by-Step: First Launch & Registering Your Project',
        steps: [
          'Look at the top-right corner of the Top Bar to check your runtime button: it displays either "Electron Desktop" (green icon) or "Browser Preview" (amber icon). Click it anytime to open the Runtime & Windows 11 Setup modal.',
          'Click the blue "Register Project" button in the top-right corner of the Top Bar.',
          'In Electron Desktop, click "Browse" and pick the root folder of your game project — for Unity, select the folder that directly contains both `Assets/` and `ProjectSettings/` (do NOT select the `Assets/` subfolder itself). For Unreal, select the folder containing your `.uproject` file.',
          'Enter a clear Project Name (auto-filled from the folder name when browsing), pick Target Engine (`Unity`, `Unreal Engine`, or `Custom`), and click "Register Project".',
          'Confirm success: your project name appears in Left Sidebar → Projects and the Top Bar breadcrumb, and Right Inspector → Project shows your detected Unity version, render pipeline, script count, and packages.',
        ],
      },
      {
        heading: 'D. Connecting Local Gemini CLI & Understanding Execution Providers',
        steps: [
          'Install the official Gemini CLI in your Windows Terminal or PowerShell: `npm install -g @google/gemini-cli`.',
          'Run `gemini` once in your terminal and complete Google sign-in. Your login stays inside your local Gemini CLI session — GameDev AI Workspace never asks you to paste raw API keys into the chat UI.',
          'Open Top Bar → Gemini Agent (or Execution → Providers & Worktrees) to confirm that Native Agent Bridge shows Detected and Authenticated.',
        ],
        bullets: [
          'Native Agent Bridge (`native_gemini` — Available): Runs your local Gemini CLI through the built-in Local Agent Bridge with `FULL` approval enforcement and `VERIFIED` execution trust across Flexible, Controlled, and Strict Deterministic modes.',
          'Orca-managed Agent (`orca_gemini` — Available with limitations, Requires external configuration or credentials): Inspects an external Orca CLI installation (`>= 0.5.0` or `GAMEDEV_ORCA_BIN`) via official JSON commands, supports Test Connection, Open Orca, and Recheck Capabilities, and strictly blocks `--yolo` or any permission-bypass flag.',
        ],
        warning:
          'Fail-Closed Security Rule: GameDev AI Workspace NEVER launches Gemini with `--yolo`. Orca Manual mode alone does not prove end-to-end mutation approval interception, so unless verified hooks are reported, Orca remains INSUFFICIENT / UNVERIFIED and is blocked from Strict Deterministic completion without silent fallback.',
      },
      {
        heading: 'E. Common Errors & How to Recover',
        bullets: [
          '"Gemini CLI Not Connected" in Right Inspector: Check that you are running Electron Desktop (not Browser Preview), run `gemini --version` in a terminal to confirm installation, then restart the app.',
          '"Invalid project directory" when registering: Make sure the path exists on disk and points to the project root folder (containing `Assets/` and `ProjectSettings/` for Unity).',
          'Cannot find a workspace tab on a smaller laptop screen: Use the `<` / `>` scroll arrows or the `⋯` ("All workspace views") menu in the Top Bar center switcher.',
        ],
      },
      {
        heading: 'F. Limitations & Availability',
        bullets: [
          'Workspace registration, Explorer, Editor, Deterministic Execution, Team, Art Direction, and Help: Available.',
          'Live Gemini CLI responses: Requires external configuration or credentials (`@google/gemini-cli` signed in on Desktop).',
          'Desktop Auto-Updater (Windows 11): Available with limitations — Top Bar → Updates checks GitHub Releases and installs NSIS updates after explicit approval, pre-install safety checks, and a SQLite backup; builds remain Unsigned QA Build until Windows Authenticode signing secrets are configured.',
        ],
      },
    ],
  },
  {
    id: 'chapter-b',
    code: 'Chapter B',
    title: 'Main Workspace, Project Explorer, Code Editor & Safe Saving',
    category: 'chapters',
    availability: 'Available',
    summary:
      'Learn every part of the 3-column IDE layout, how to find and edit C#/C++/JSON files safely with Monaco Editor, how SHA-256 save protection prevents overwrites, and how to attach files to Gemini Agent.',
    body: [
      {
        heading: 'A. What Is This Section & When to Use It?',
        paragraphs: [
          'The Editor workspace is your everyday home base for reading and editing game scripts (`.cs`, `.cpp`, `.h`, `.shader`, `.json`, `.md`). Even if you have never used a code editor before, every panel has one clear job.',
        ],
      },
      {
        heading: 'B. Understanding the 5 Screen Zones',
        bullets: [
          'Top Bar: Shows the app title, active project & Git branch, the 9 main view tabs (`Editor`, `Gemini Agent`, `Execution`, `Art Direction`, `Animation Studio`, `Approvals`, `Team`, `Token Benchmark`, `Help`), runtime status, and `Register Project`.',
          'Left Sidebar: Four quick tabs — `Explorer` (your project files + full-text code search), `Projects` (switch, refresh, or unregister projects), `Git` (branches, commits, safe revert), and `Team` quick view.',
          'Center Workbench: Displays whichever main view you selected in the Top Bar. In `Editor` mode, this hosts your open file tabs and the Monaco code editor.',
          'Right Inspector: Three tabs — `Approvals` (Gemini CLI health + pending AI edits), `Project` (Unity/Unreal metadata, script counts, packages), and `File Info` (file size, language, genuine 64-character SHA-256 digest, `Attach File to Agent Context`, and Team file claim toggle).',
          'Bottom Panel: Five tabs — `Activity Log`, `Team Feed`, `Recovery` (task rollbacks & file snapshots), `Git Status`, and `Output` (runtime messages). Click the chevron on the right to collapse or expand it.',
        ],
      },
      {
        heading: 'C. Step-by-Step: Opening, Editing & Saving a Script Safely',
        steps: [
          'In Left Sidebar → Explorer, click a folder arrow (for example `Assets/Scripts`) to expand it, then click a file such as `PlayerMovementController.cs`.',
          'The file opens in a tab in the Center Workbench using the `gamedev-dark` Monaco editor.',
          'Make your edit. An unsaved indicator dot appears on the tab so you know changes are not written to disk yet.',
          'Press `Ctrl+S` (Windows/Linux) or `Cmd+S` (macOS), or click the Save button in the Editor toolbar. The workspace checks the file\'s SHA-256 digest before writing so you never accidentally overwrite an edit made outside the app (for example, inside Unity or Visual Studio).',
          'To let Gemini Agent inspect this file, open Right Inspector → File Info and click "Attach File to Agent Context".',
        ],
      },
      {
        heading: 'D. Key Explorer & Editor Controls Explained',
        bullets: [
          'Search box in Explorer: Searches inside text files across your project without touching Unity `Library/` or `.git/` folders.',
          'New File / New Folder / Rename / Delete buttons: Create, rename, or delete entries strictly inside your project root. Deleting a file ALWAYS opens a confirmation dialog first and records an entry in the Activity Log.',
          'Unsaved Tab Guard: If you try to close a modified tab or switch away with unsaved edits, the editor warns you instead of silently discarding your work.',
          'Binary File Protection: Images, audio, prefabs marked binary, and `.dll` files are automatically marked `Binary Protected (Read-only)` so text editing cannot corrupt them.',
        ],
      },
      {
        heading: 'E. Practical Beginner Example: Asking Gemini About a Script',
        steps: [
          'Open `Assets/Scripts/PlayerMovementController.cs` in the Editor.',
          'Open Right Inspector → File Info and click "Attach File to Agent Context".',
          'You are switched to `Gemini Agent` with `PlayerMovementController.cs` shown as an attached chip above the prompt box.',
          'Ask in plain language (English or Persian/RTL): "Explain what FixedUpdate does in this script and point out any bugs."',
          'Read the explanation. Zero files are modified during analysis.',
        ],
      },
      {
        heading: 'F. Approvals, Safety & Common Errors',
        bullets: [
          'Path Boundary Protection: Attempts to open or write paths like `../outside.txt` or symlinks escaping the project root are always blocked.',
          '"File changed on disk" save conflict: Another program (like Unity or Git) changed the file while your tab was open. Reload the file or copy your edits before saving so you do not lose external work.',
          'Agent proposed a change instead of editing directly: This is intentional! Open Top Bar → Approvals (or Right Inspector → Approvals) to inspect the unified Diff before approving.',
        ],
      },
    ],
  },
  {
    id: 'chapter-c',
    code: 'Chapter C',
    title: 'Gemini Agent, Execution Workspace, Approvals & Recovery',
    category: 'chapters',
    availability: 'Available',
    summary:
      'Understand how Gemini Agent conversations, sessions, Execution Modes, Task Contracts, plan-bound Approvals, Verification, Operation Replay, Safe Rollback, and Managed Git Worktrees protect your game project.',
    body: [
      {
        heading: 'A. What Is This Section & When to Use It?',
        paragraphs: [
          'Use **Gemini Agent** (Top Bar → Gemini Agent) when you want to ask questions, attach files, discuss game architecture, or request proposed code edits and Unity CLI actions. Use **Execution** (Top Bar → Execution) when you want structured, audited, step-by-step task execution with mandatory verification and rollback. Use **Approvals** (Top Bar → Approvals) to inspect exact line-by-line diffs before anything touches your project.',
        ],
      },
      {
        heading: 'B. Gemini Agent Sessions, Context & Model Controls',
        bullets: [
          'Conversations / Sessions Sidebar: Keep separate chats for different gameplay features so each topic stays focused and uses fewer tokens. Conversations are strictly private to your local account.',
          'Context Attachment Chips: Click file chips (or use Right Inspector → Attach File to Agent Context) to send exact file contents. The app also injects project engine info, active team file claims, and pinned Shared Knowledge automatically.',
          'Model Selector: Lets you inspect or switch the Gemini CLI model used for responses (note: live model execution requires Desktop + authenticated Gemini CLI).',
          'Unity Context Bar & "Propose Unity Action" Drawer: When a Unity project is active, Gemini Agent shows the detected Unity version, CLI status, and Pipeline status, and lets you stage structured Unity proposals (Diagnostics, Run Edit/Play Tests, Build, Recompile) that ALWAYS require explicit human Approve & Execute.',
          'Live Agent Activity Card (AI Studio-style): When you send a prompt in Gemini Agent, a live status card appears directly at the bottom of the conversation showing real observed phases (Preparing → Running → Using Tool → Streaming → Awaiting Approval), an elapsed timer, expandable steps, live streaming preview, and a Stop button. As soon as the agent finishes, the live card is replaced cleanly by the final response with a compact collapsible summary bar ("Completed in X.Xs · N steps").',
          'Persian / RTL & Mixed-Language Support: Writing prompts in Persian or Arabic automatically aligns paragraphs right-to-left while keeping code snippets, file paths (`Assets/Scripts/Player.cs`), and commands left-to-right so paths never get scrambled.',
        ],
      },
      {
        heading: 'C. Choosing an Execution Mode (Execution Workspace)',
        bullets: [
          'Flexible Mode: Routine non-destructive file steps within your RBAC role may run with full logging, while destructive or sensitive operations (deletions, shell commands, dependency installs, Git mutations, config changes) STILL require explicit approval.',
          'Controlled Mode (Default — Best for Beginners): Builds a clear, validated Execution Plan showing every target file and step, then pauses in `AWAITING_APPROVAL` until you review and click Approve Plan.',
          'Strict Deterministic Mode: Pins your Git commit + SHA-256 project fingerprint, fixed seed, prompt version, model, and runtime; blocks unplanned edits or unapproved tools; disallows silent retries; and requires a provider with `FULL` approval enforcement.',
        ],
        warning:
          'Honesty Notice: Strict Deterministic Mode strongly improves execution-layer reproducibility and auditability, but cannot guarantee identical outputs from a probabilistic LLM or nondeterministic external tools.',
      },
      {
        heading: 'D. Execution State Machine, Approvals & Verification',
        paragraphs: [
          'Every structured task follows a backend-validated lifecycle saved in SQLite so interrupted work recovers cleanly across restarts:',
          '`IDLE → PLANNING → VALIDATION → AWAITING_APPROVAL → EXECUTING → VERIFYING → COMPLETED`',
          'Safety stop states include `REJECTED`, `BLOCKED` (external file drift, teammate file claim, or unavailable verification tool), `VERIFICATION_FAILED`, `ROLLBACK_REQUIRED`, `FAILED`, and `CANCELLED`.',
        ],
        bullets: [
          'Plan-Bound Approvals: Clicking "Approve Plan" binds a SHA-256 hash to the exact plan steps and target files. If the plan changes or files on disk drift externally, approval is invalidated immediately.',
          'Approval Queue Synchronization: If you later restore a file snapshot or roll back a task, the Approvals view automatically updates that operation badge from `applied` to `restored` or `reverted` (never falsely marking it `rejected`).',
          'Mandatory Verification: A task cannot reach `COMPLETED` unless every required check passes (file existence, SHA-256 match, zero unexpected edits).',
        ],
      },
      {
        heading: 'E. Snapshots, Operation Replay, Safe Rollback & Git Worktrees',
        bullets: [
          'Pre-Change File Snapshots (Bottom Panel → Recovery): Captured automatically BEFORE any approved AI edit writes to disk. Click "Restore File" to undo a single file.',
          'Task Rollback (Execution → Verification & Diffs or Bottom Panel → Recovery): Restores only files changed by that task and automatically preserves any file you edited manually afterward.',
          'Operation Replay vs Task Re-execution: Operation Replay re-applies recorded file steps against the exact baseline fingerprint (blocked if files drifted); Task Re-execution starts a brand-new attempt that always pauses in `AWAITING_APPROVAL`.',
          'Managed Git Worktrees (Execution → Providers & Worktrees): On Electron Desktop with Git, create isolated branch directories for parallel tasks. Safe removal NEVER runs `--force` and refuses to delete dirty worktrees.',
          'Safe Provider Switching: Enforces One Task, One Active Execution Owner. Switching between Native Agent Bridge and Orca stops the current session, reconciles files/Git, increments the attempt number, invalidates prior approvals, and returns to `AWAITING_APPROVAL`.',
        ],
        warning:
          'Git Worktrees isolate files during development, but they are NOT security sandboxes. Always review every plan and diff before approving.',
      },
      {
        heading: 'F. Common Errors & Recovery',
        bullets: [
          'Task enters `BLOCKED`: Look at the reason banner — usually another teammate claimed the file, or the file changed on disk after you approved the plan. Click "Check External Changes" and either "Revalidate & Rebaseline" or "Cancel".',
          'Cannot click "Approve Plan": Check your active team role in Top Bar → Team. `Reviewer` accounts are read-only; switch to `Developer`, `Lead`, or `Owner`.',
          'Want to undo an approved change immediately: Open Bottom Panel → Recovery and click "Restore File" or "Rollback Task", then confirm in the safety dialog.',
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
      'Coordinate multiple developers and AI agents safely with backend-enforced RBAC roles, centralized Git hosting, shared project knowledge, active file claims, and strict personal privacy boundaries.',
    body: [
      {
        heading: 'A. What Is This Section & When to Use It?',
        paragraphs: [
          'Open **Top Bar → Team** whenever two or more people (or multiple AI agents) work on the same game project. Even solo developers benefit from pinning architectural rules in Shared Knowledge so Gemini Agent remembers your project conventions.',
        ],
      },
      {
        heading: 'B. Centralized Project Authority vs Personal Privacy',
        bullets: [
          'Shared with the Team: Central Git repository metadata, project tasks, pinned Shared Project Knowledge, active file claims, and shared Team Activity events.',
          'Strictly Private to You: Your local Gemini CLI login/credentials, your private chat conversations, your personal agent memory, and uncommitted local experiments are NEVER shared with teammates.',
        ],
      },
      {
        heading: 'C. Team Roles (Backend-Enforced RBAC)',
        bullets: [
          'Owner & Lead: Full project permissions — manage team members, configure Git hosting, approve plans, install dependencies/packages, and run Git safe reverts.',
          'Developer: Edit files, claim files, stage and approve routine code/art/execution plans, create worktrees, and publish Shared Knowledge. Cannot install dependencies or revert Git commits without Lead/Owner authority.',
          'Reviewer (Read-Only): Inspect files, execution plans, diffs, validation reports, and history, but blocked by the backend from approving mutating plans, writing files, or modifying Git/worktrees.',
        ],
      },
      {
        heading: 'D. Step-by-Step: Claiming Files & Pinning Shared Knowledge',
        steps: [
          'Open Top Bar → Team → Members to verify your active member profile and RBAC role.',
          'Open Team → Shared Knowledge, write a rule (e.g., "All character controllers use FixedUpdate at 60Hz"), optionally link related files, and click Pin so Gemini Agent includes it in team sessions.',
          'Before editing a busy script (such as `PlayerMovementController.cs`), open it in Editor → Right Inspector → File Info and click "Claim File for Active Agent".',
          'When finished committing your changes, click "Release File Claim" so teammates can edit that file without triggering conflict blocks.',
        ],
      },
      {
        heading: 'E. Common Errors & Limitations',
        bullets: [
          'Execution task blocked by file claim: Check Team → Overview or Right Inspector → File Info to see which teammate claimed the file and coordinate before overriding.',
          'Shared Knowledge sync vs Git sync: Shared Knowledge lives in the workspace SQLite hub separately from Git commits so team notes do not pollute your Git history.',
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
      'Use the built-in Git sidebar and Bottom Panel to initialize repositories, connect remotes, automatically check remote status (Fetch), approve selective Commits, Pulls, and Pushes, resolve merge conflicts safely, and run non-destructive Safe Reverts.',
    body: [
      {
        heading: 'A. What Is This Section & When to Use It?',
        paragraphs: [
          'Git is your game project\'s permanent time machine and team synchronization engine. Open **Left Sidebar → Git** whenever you want to connect a remote repository, review incoming/outgoing commits (`ahead / behind`), commit selected files, pull updates with an automatic safety checkpoint, push to your team remote, or resolve merge conflicts.',
        ],
      },
      {
        heading: 'B. Before You Start',
        bullets: [
          'Electron Desktop requires Git installed on your workstation (`git --version`).',
          'Browser Preview includes an interactive simulated Git repository (`origin`, `ahead / behind`, Pull/Push/Conflict flows) so you can preview every workflow safely.',
          'Remote Git authentication (GitHub, GitLab, Bitbucket) relies on your workstation\'s existing SSH keys or Git Credential Manager (`Requires external configuration or credentials`). Embedded URL credentials are automatically redacted before display or logging.',
        ],
      },
      {
        heading: 'C. Step-by-Step: Remote Sync, Selective Commits & Explicit Approvals',
        steps: [
          'Click the "Git" tab in the Left Sidebar. If your folder is not a Git repository yet, click "Initialize Git Repository".',
          'In the Remote Sync card, click "Connect Remote" (or "Edit") to configure `origin`. Once connected, the workspace runs automatic read-only `git fetch` checks when opening the project, focusing the window, and every 2 minutes to keep `ahead · behind` counts fresh.',
          'Review changed files (`M` modified, `A` added, `D` deleted, `?` untracked) and toggle checkboxes if you only want to commit specific files. Type a clear commit message and click "Review & Commit", then confirm inside the explicit Git Approval modal.',
          'Click "Pull" to bring down remote commits. After your explicit approval, the workspace records a non-destructive pre-pull Git checkpoint (`refs/gamedev-ai/checkpoints/...`) before running a safe fast-forward or merge pull.',
          'Click "Push" to publish your commits (with automatic `-u` upstream setup on new branches). Push is blocked if your branch is behind remote, and `--force` is never used.',
          'To undo an older commit safely, click "Safe Revert" next to that commit and confirm in the Destructive Action modal (`git revert --no-edit`).',
        ],
        warning:
          'GameDev AI Workspace NEVER runs automatic `git reset --hard`, `git clean -fd`, or `git push --force`. Every Commit, Pull, Push, and Merge Abort requires your explicit human approval.',
      },
      {
        heading: 'D. Handling Merge Conflicts Safely',
        steps: [
          'If a Pull encounters conflicting edits, a red "Merge Conflicts" banner appears in Left Sidebar → Git and Bottom Panel → Git Status.',
          'Click "Open" next to a conflicted file to edit it in Monaco Editor and remove all `<<<<<<<`, `=======`, and `>>>>>>>` markers, then save (`Ctrl+S`).',
          'Click "Resolved" next to that file — the backend verifies no conflict markers remain before staging it (`git add`).',
          'Once all conflicts are resolved, commit the merge. Or click "Abort Merge" (requires explicit approval) to cleanly cancel the merge and return to your pre-merge state.',
        ],
      },
      {
        heading: 'E. Git Checkpoints vs File Recovery Snapshots',
        bullets: [
          'Non-Destructive Git Checkpoints: Stored under `refs/gamedev-ai/checkpoints/<taskId>` (including pre-pull checkpoints) using `git stash create` + `git update-ref` without touching your working tree or staging area.',
          'Pre-Change File Snapshots: Exact before/after file contents + SHA-256 hashes stored in SQLite for every file edited by an approved AI task or Unity package install — works even in projects without Git initialized.',
        ],
      },
      {
        heading: 'F. Common Errors & Limitations',
        bullets: [
          '"Review & Commit" button is disabled: Either there are zero changed files selected, your commit message is blank/whitespace, or Git is not initialized yet.',
          '"Mark Resolved" blocked: Conflict markers (`<<<<<<<`, `=======`, `>>>>>>>`) were still found in the saved file; remove all markers and save before marking resolved.',
          'Push blocked while behind remote: Run Fetch and Pull first so you never overwrite teammate commits.',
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
        heading: 'A. What Is This Section & When to Use It?',
        paragraphs: [
          'Open **Top Bar → Art Direction** before generating or authoring any game art or animations. It acts as your studio\'s single source of truth so every sprite, rig, prop, and animation follows the exact same colors, proportions, and technical standards.',
        ],
      },
      {
        heading: 'B. Structured Project Art Bible & Mandatory Rules',
        paragraphs: [
          'Open **Art Direction → Art Bible** to author structured rules across all 7 required categories: Global Art Direction, Color & Lighting, Character Design, Environment & Props, Animation Direction, VFX Direction, and Technical Standards.',
          'Each rule has a priority tier: `Mandatory Constraint`, `Preferred Characteristic`, `Optional Stylistic Guidance`, `Category-Specific Constraint`, or `Technical Requirement`. Mandatory constraints are enforced in the backend and cannot be silently overridden by an Agent, Recipe, or Production Profile.',
        ],
        warning:
          'Approving a new Art Bible version supersedes the previous version, persists a Change Impact Report under Impact & Versions, and marks older contracts as invalidated — without ever silently regenerating or overwriting existing assets.',
      },
      {
        heading: 'C. Reference Asset Library & Persistent Character Identity',
        bullets: [
          'Every reference in **Art Direction → Reference Library** carries an explicit role (`Character Identity`, `Art Style`, `Color`, `Composition`, `Motion`, `Material`, `Environment`, or `Shape & Silhouette`) and a deterministic SHA-256 hash.',
          'Reference paths are strictly confined inside the project directory (blocking `../` traversal, absolute paths, `.git/`, and `Library/`). Preview uploads validate PNG/JPEG/WebP data URLs up to 1.5 MB.',
          'In **Art Direction → Characters**, bind approved front/side/back references, palette, proportions, clothing, and distinctive features to a Persistent Character Identity so Idle, Walk, Run, Attack, Jump, and Death contracts reuse the exact same approved character.',
        ],
      },
      {
        heading: 'D. Step-by-Step: Production Profiles, Compiler & Asset Production Contracts',
        steps: [
          'Configure category standards in **Art Direction → Production Profiles** (all 8 categories supported: Character, Environment, Prop, 2D Animation, 2D Skeletal, 3D Animation, VFX, UI Art). Attempts to override mandatory Art Bible rules are rejected by the backend.',
          'Open **Art Direction → Compiler & Contracts**, select an Asset Category, Production Profile, optional Character Identity, optional Recipe, approved References, and Target Provider Capability Spec, then click **Compile Production Contract**.',
          'Inspect the compiled instruction package: Art Bible version, mandatory constraints, reference IDs and SHA-256 hashes, prompt instructions, validation criteria, and any unsupported requirements.',
          'Click **Approve Contract** as an authorized human (Owner, Lead, or Developer). Agents and Reviewers are blocked from approving contracts, references, or Art Bible versions.',
        ],
        warning:
          'If a target provider spec lacks a mandatory Art Bible capability, the compiler marks the contract BLOCKED. Standard approval is rejected unless an authorized human records an explicit Authorized Alternative note. Check the Top Bar Art Direction status badge for active Animation Studio modules (`2D Frame`, `2D Skeletal`, `3D Character`, `VFX & Environment Planned`, `Cloud Needs Key`).',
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
        heading: 'A. Four Animation Categories & Real Availability',
        bullets: [
          '2D Frame-by-Frame (`Available with limitations`): Active end-to-end with presets (`idle`, `walk`, `run`, `attack`, `jump`, `fall`, `hit`, `death`, `interaction`, `custom`), local RGBA PNG processing, spritesheet packing, metadata JSON, timeline review, frame revision, and operation replay.',
          '2D Skeletal Animation (`Available with limitations`): Active end-to-end with layered RGBA PNG character parts, acyclic bone hierarchy, joint rotation limits, interactive 2D Canvas bone-overlay player, immutable keyframe & layer motion editor, and `local_skeletal_2d_authoring`. Raster-only cloud providers (`gemini_cloud_image`) are truthfully blocked from producing skeletal rig data.',
          '3D Character Animation (`Available with limitations`): Active end-to-end with deterministic Text-to-Motion presets, Unity Humanoid (15 required Mecanim bones) and Generic (quadruped) skeletons, Root Motion modes (`in_place`, `apply_root_motion`, `bake_into_pose`), interactive Canvas 3D forward-kinematics orbit viewport, immutable 3D keyframe & root-motion revisions, and explicit skeleton retargeting checks via `local_motion_3d_authoring` ($0 cloud cost). Reference-Video-to-Motion and cloud 3D motion remain blocked until a verified external 3D API & credentials are configured; native binary `.fbx` is NEVER fabricated.',
          'VFX & Environment Animation (`Planned / Not yet implemented` — Global Phase 7): Represented in UI/API; backend returns `501 ANIMATION_TYPE_NOT_IMPLEMENTED`.',
        ],
      },
      {
        heading: 'B. 2D Frame-by-Frame Review, Revision & Operation Replay',
        bullets: [
          'Interactive Timeline Player: Play/Pause, Prev/Next frame, Loop toggle, Zoom (1x–4x), Alpha Checkerboard grid, and a Preview-only FPS slider that never mutates source files.',
          'Side-by-Side Comparison: Compare any two revisions with dimensions, FPS, Art Bible version, and Spritesheet SHA-256.',
          'Frame-Level Revision: Nudges or tints a single frame into a new immutable revision while preserving previous revisions and immutable raw provider outputs.',
          'Operation Replay: Re-runs deterministic local PNG resizing, chroma-key alpha cleanup, and spritesheet packing directly from preserved raw outputs with $0 cloud cost.',
        ],
      },
      {
        heading: 'C. 2D Skeletal Canvas Player, Bone Hierarchy & Keyframe Motion Editor',
        bullets: [
          'Interactive 2D Skeletal Canvas Player: Evaluates forward kinematics across layered character part PNGs with Play/Pause, Loop toggle, Zoom (1x–4x), Alpha Grid, continuous time scrubber, and toggleable Bone & Joint Overlay.',
          'Bone Hierarchy & Layer Inspectors: Inspect parent-child bones, bone lengths, joint rotation constraints, and per-layer bone bindings, Z-order, and visibility.',
          'Immutable Keyframe Motion Editor: Edit bone rotation/offset keyframes or layer Z-order/visibility and save into a new immutable revision (rev 2, rev 3, ...) with automatic re-validation while preserving earlier revisions.',
        ],
      },
      {
        heading: 'D. 3D Character Orbit Viewport, Keyframe Revision & Explicit Retargeting',
        bullets: [
          'Interactive 3D Orbit Viewport: Evaluates Unity intrinsic Z-X-Y forward kinematics on Canvas with mouse-drag Yaw/Pitch orbit, wheel/slider Zoom, Reset View, Y=0 ground grid, root-motion XZ trail, clickable 3D joints, and live world coordinates. Preview camera controls never mutate source assets.',
          'Immutable 3D Keyframe & Root-Motion Editor: Edit FPS, Loop, Root Motion mode, bone Euler rotations (`rotX`/`rotY`/`rotZ`), or root position offsets into a brand-new immutable revision while preserving earlier revisions.',
          'Explicit Retargeting Compatibility Check: Never assumes arbitrary motion fits every skeleton; tests compatibility against Humanoid or Generic target rigs, records mapped/unmapped bones in `retargetingReport`, and re-runs all 7 `char3d_*` checks.',
        ],
      },
      {
        heading: 'E. Common Errors & Safety',
        bullets: [
          'No contracts listed in Create & Jobs: Go to Top Bar → Art Direction → Compiler & Contracts and approve a contract first.',
          'Cloud image job reports `BLOCKED`: Server-side `GEMINI_API_KEY` is not set; either configure it in the server environment or use the clearly badged `local_test_fixture_2d` / local authoring adapters for offline verification.',
        ],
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
        heading: 'A. Separation of Responsibilities (Plain English)',
        bullets: [
          'Project Art Bible defines HOW THE PROJECT SHOULD LOOK.',
          'Asset Production Recipe defines HOW A CATEGORY OF ASSET IS PRODUCED (prompt templates, required reference roles, generation settings, processing pipeline, validation criteria, export settings).',
          'Asset Production Contract defines HOW A SPECIFIC ASSET MUST BE PRODUCED (immutable snapshot bound to exact Art Bible, Profile, Recipe, and Reference versions).',
        ],
      },
      {
        heading: 'B. Step-by-Step: Creating, Versioning & Reusing a Recipe',
        steps: [
          'Open Top Bar → Art Direction → Recipes to create a new Recipe (v1) or update an existing Recipe (creates v2, v3, etc.).',
          'Click "Use in Compiler" on any Recipe card (or pick it in Compiler & Contracts) to apply its templates and settings to a new Asset Production Contract.',
          'Review the compiled package and approve the new contract explicitly.',
        ],
        warning:
          'Reusing a Recipe always requires a fresh Asset Production Contract and explicit human approval. Updating a Recipe never silently alters previously approved contracts or assets.',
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
        heading: 'A. Evidence-Backed Technical, Visual, Animation, 2D Skeletal & 3D Character Checks',
        bullets: [
          'Technical Checks: File integrity, resolution, alpha transparency, frame count, spritesheet integrity, FPS metadata, and naming convention.',
          'Visual Checks: RGB palette distance vs Art Bible hex colors, silhouette IoU vs approved Reference PNG, plus subjective lighting/style criteria.',
          'Animation Checks: Cross-frame ground baseline alignment, bounding-box scale stability, corrupted/duplicate frame detection, and loop continuity.',
          '2D Skeletal Checks: Structured rig/clip presence (never raster-only), acyclic bone topology (catches cycles/orphans), layer-to-bone PNG integrity, keyframe bone/joint constraint validation, Unity `com.unity.2d.animation` metadata, and subjective motion naturalness (`skel_motion_naturalness_subjective`).',
          '3D Character Checks (7 `char3d_*` criteria): `char3d_structured_data_present`, `char3d_skeleton_topology_acyclic`, `char3d_unity_rig_and_humanoid_mapping` (15 required Unity Humanoid bones), `char3d_retargeting_compatibility`, `char3d_root_motion_consistency`, `char3d_export_format_truthfulness` (`nativeFbxFabricated === false`), and `char3d_motion_naturalness_subjective` (always `UNVERIFIED`).',
        ],
      },
      {
        heading: 'B. Truthful Statuses & Hard Approval Blocking',
        bullets: [
          '`PASS` / `WARNING` / `FAIL` / `NOT_APPLICABLE` / `UNVERIFIED` are explicitly distinguished.',
          'Critical `FAIL` checks (including bone cycles, missing Humanoid bones, retargeting mismatches, or root-motion drift) set `canApprove = false` and block human approval on the backend (`VALIDATION_REQUIRED_OR_BLOCKED`).',
          'Subjective checks (lighting mood, stylistic nuance, 2D/3D motion naturalness) are always marked `UNVERIFIED` with `requiresHumanReview = true` — never fabricated as `PASS`.',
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
        heading: 'A. Immutable Lineage Chain & Privacy Redaction',
        bullets: [
          'Every revision retains its Art Bible version, Reference SHA-256 hashes, Profile/Recipe/Contract versions, Provider/Model metadata, Provenance source, Processing Operation hashes (including `replayedFromOperationId`), 2D Skeletal `rigHash`/`clipHash`, 3D Character `motion3dData` (`skeletonHash`, `clipHash`, `rigType`, `rootMotionMode`, `retargetingCompatible`, `nativeFbxFabricated: false`), Validation Runs, Review/Approval, Unity Imports, and Git checkpoint ref/hash.',
          'Creating a new frame revision, skeletal motion revision, 3D keyframe/retarget revision, or replayed revision never erases the prior revision lineage.',
          'Click "Export Manifest (.json)" to download a complete JSON record with private prompts, credentials, and personal agent context redacted.',
        ],
      },
    ],
  },
  {
    id: 'chapter-k',
    code: 'Chapter K',
    title: 'Unity Asset Importer (2D Frame, 2D Skeletal & 3D Character Active)',
    category: 'chapters',
    availability: 'Available with limitations',
    summary:
      'Stage, approve, validate, and selectively roll back 2D sprite, 2D skeletal, and 3D Humanoid/Generic character imports into Unity with pre-import binary backups, Git checkpoints, bone-curve AnimationClip YAML, Avatar setup metadata, and zero fabricated .fbx files. (For standalone Unity CLI builds, tests & Unity Pipeline, see Chapter N.)',
    body: [
      {
        heading: 'A. Safe Unity 2D, 2D Skeletal & 3D Character Import Workflow',
        steps: [
          'Only human-approved revisions passing mandatory Visual Consistency Validation can be planned.',
          'Open Animation Studio → Unity Export and click "Plan Unity Import" to inspect every target file (create vs overwrite), import configuration, required Unity packages, and — for 3D Character — Humanoid (`animationType=3`) vs Generic (`animationType=2`) Avatar settings and explicit FBX non-fabrication disclosure without writing to disk.',
          'Click "Approve & Execute Import". The backend enforces explicit overwrite confirmation when existing files would be replaced, writes binary pre-import backups and a non-destructive Git checkpoint, writes verified artifacts (for 3D Character: `_Skeleton3D.json`, `_MotionClip3D.json`, `_Motion3D.anim` Unity YAML 3D bone curves, `_Unity3DAvatarSetup.json`, and optional `_preview_turntable.png`), and runs 4 post-import disk checks (explicitly verifying zero `.fbx` files were fabricated).',
          'Use "Selective Rollback" anytime to restore overwritten originals, remove untouched new files, and preserve any post-import external edits.',
        ],
        warning:
          '2D Skeletal export targets Unity official `com.unity.2d.animation` only. 3D Character export outputs verified Unity YAML `.anim` + Avatar setup JSON and NEVER fabricates binary `.fbx` files. VFX & Environment Unity importer is Planned / Not yet implemented (Global Phase 7).',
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
        heading: 'A. Provider Registry & Credential Security',
        bullets: [
          'Gemini Cloud Image (`gemini_cloud_image`): Reads `GEMINI_API_KEY` exclusively on the server process. Reports `BLOCKED_BY_MISSING_CREDENTIALS` if unset. Explicitly declares `supportsStructuredSkeletalRig: false`, `supportsStructured3DMotion: false`, and `supportsReferenceVideoToMotion: false`.',
          'Local Deterministic 2D Skeletal & 3D Motion Authoring (`local_skeletal_2d_authoring`, `local_motion_3d_authoring`): Local structured authoring providers ($0 cloud cost; native binary `.fbx` export and Reference-Video-to-Motion remain false and honestly disclosed).',
          'Local Test Fixtures (`local_test_fixture_2d`, `local_test_fixture_3d`): Clearly labeled `NON_PRODUCTION_TEST_FIXTURE` for deterministic 2D and 3D defect testing; never presented as real cloud generation.',
          'Planned Cloud 3D Motion Provider (`planned_3d_motion_cloud`): Honestly marked `BLOCKED_BY_MISSING_CREDENTIALS` until a verified external 3D motion API and credentials are configured.',
          'Cost Limits, Deduplication & Cancellation: Per-job limit, project budget limit, and optional user quota block over-budget jobs with `COST_LIMIT_REACHED` before submission; duplicate idempotency keys deduplicate; cancellation distinguishes `local_cancelled` vs `confirmed_remote_cancelled`.',
        ],
      },
    ],
  },
  {
    id: 'chapter-m',
    code: 'Chapter M',
    title: 'Token Benchmark & Context Engineering Lab',
    category: 'chapters',
    availability: 'Available with limitations',
    summary:
      'Measure, compare, and optimize context-window efficiency across game-development scenarios with honest telemetry provenance, deterministic Context Engineering Lab experiments, and per-project token budgets.',
    body: [
      {
        heading: 'A. Purpose & Three Workspace Views',
        paragraphs: [
          'Open **Top Bar → Token Benchmark** to see how much prompt text, shared knowledge, and code are sent to AI workflows, compare Baseline vs Optimized runs, and set token budgets without fabricating provider billing numbers.',
        ],
        bullets: [
          'Benchmark Suite: Runs reproducible suites (Suites A through H covering Unity C#, Unreal C++, Art Direction, Animation, Team Knowledge, and Multi-File tasks). Suite D (Blender) is explicitly labeled Deferred until a real Blender integration exists.',
          'Context Engineering Lab: Compares context-shaping strategies (file slicing, pinned knowledge budgets, diff-only context, and summary compression) side by side and exports JSON or Markdown benchmark reports.',
          'Governance & Budgets: Configures per-task and per-project token warning/hard-cap thresholds, inspects budget compliance history, and prevents runaway context inflation.',
        ],
      },
      {
        heading: 'B. Telemetry Provenance (Never Fabricated)',
        bullets: [
          'Provider-Reported: Real usage counts returned directly by an authenticated provider/CLI response.',
          'Locally Estimated: Deterministic local token estimation computed from exact prompt/file payloads when a live provider response is unavailable (for example, in offline runs or Browser Preview).',
          'Workflow Proxy: Structural or step-level measurement derived from local workspace artifacts when provider billing telemetry does not apply.',
        ],
        warning:
          'Always check the provenance badge before comparing runs. Locally Estimated and Workflow Proxy numbers are deterministic engineering baselines, not billed provider invoices.',
      },
      {
        heading: 'C. Practical Tips & Limitations',
        bullets: [
          'Browser Preview and offline desktop runs operate deterministically using Locally Estimated / Workflow Proxy provenance unless a live authenticated Gemini CLI session reports real provider token counts.',
          'Use "Export JSON" or "Export Markdown" in the Token Benchmark toolbar to archive baseline measurements before and after changing Shared Knowledge pins.',
        ],
      },
    ],
  },
  {
    id: 'chapter-n',
    code: 'Chapter N',
    title: 'Native Unity CLI & Optional Unity Pipeline',
    category: 'chapters',
    availability: 'Available with limitations',
    summary:
      'Complete beginner and security guide to the official standalone Unity CLI (`unity`), environment variable precedence (`GAMEDEV_UNITY_CLI_BIN` then `UNITY_CLI_PATH`), local-only project profiles (`--no-cloud --bare` vs `--no-cloud`), collision-checked Builds, Edit/Play Mode NUnit Tests, Optional Unity Pipeline (`com.unity.pipeline >= 0.8.0` with OS localhost verification), main-process RBAC approvals, and the five Gemini Agent Unity proposal presets.',
    body: [
      {
        heading: 'A. What Is Unity CLI? (Unity CLI vs Unity Hub vs Unity Editor)',
        paragraphs: [
          'If you are new to Unity development, it is easy to confuse three different Unity programs. GameDev AI Workspace integrates with the official standalone **Unity CLI** (`unity`) — NOT the legacy deprecated Unity Hub CLI:',
        ],
        bullets: [
          'Unity Editor: The full visual 3D/2D game engine window where you build scenes, inspect objects, and press Play.',
          'Unity Hub: The launcher app used to install Editor versions, modules (Windows/Android/WebGL), and manage licenses.',
          'Official Standalone Unity CLI (`unity` — Experimental): Unity\'s official modern command-line tool that lets GameDev AI Workspace inspect installed Editors, check your project version, run builds and tests, and — optionally — send structured commands to a running Unity 6.0+ Editor.',
          'Legacy Unity Hub CLI (`Unity Hub.exe -- --headless`): An older, deprecated interface. GameDev AI Workspace does NOT build new features around the legacy Hub CLI.',
        ],
        warning:
          'Experimental Status Notice: Unity\'s official standalone `unity` CLI is marked experimental by Unity. GameDev AI Workspace probes `unity --help` and per-subcommand `--help` (cached by exact executable and CLI version) so it only uses commands and flags verified on your installed CLI.',
      },
      {
        heading: 'B. Before You Start (Installing & Executable Discovery Precedence)',
        paragraphs: [
          'GameDev AI Workspace NEVER installs, updates, or authenticates Unity CLI automatically. Executable discovery uses this exact precedence order: (1) `GAMEDEV_UNITY_CLI_BIN` (preferred Workspace-specific override), (2) `UNITY_CLI_PATH` (backward-compatible legacy fallback), (3) system `PATH`, and (4) official standalone / Unity Hub-managed installation folders.',
        ],
        commands: [
          {
            command: 'unity --version',
            explanation: 'Prints the installed standalone Unity CLI version. If Windows says "not recognized", add Unity CLI to your PATH or set GAMEDEV_UNITY_CLI_BIN (preferred) or UNITY_CLI_PATH.',
          },
          {
            command: 'unity --help',
            explanation: 'Lists top-level subcommands. GameDev AI Workspace also probes subcommand help (e.g., `unity projects create --help`, `unity pipeline install --help`) and caches capabilities per executable + CLI version.',
          },
          {
            command: 'unity editors list --format json',
            explanation: 'Lists installed Unity Editors (automatically falling back to `unity editors --format json` and `unity editors` on CLI releases without a `list` subcommand).',
          },
          {
            command: 'unity auth status --format json',
            explanation: 'Checks safe authentication state without displaying tokens. Run `unity auth login` in your own terminal before installing Unity Pipeline.',
          },
        ],
        bullets: [
          'In Browser Preview: Unity CLI is honestly reported as "Not Detected" because web browsers cannot run local Windows executables. You can still inspect virtual `ProjectSettings/ProjectVersion.txt` and `Packages/manifest.json` files.',
          'Authentication & Secret Redaction: Sign in to Unity Hub / Unity CLI externally (`unity auth login`). GameDev AI Workspace shows only safe summary statuses and scrubs Bearer tokens, JWTs, Pipeline tokens, license serials, and sensitive `UNITY_*`/`GAMEDEV_*` environment dumps from logs.',
        ],
      },
      {
        heading: 'C. Step-by-Step: Using Execution → Unity CLI',
        steps: [
          'Open **Top Bar → Execution** and click the **Unity CLI** tab.',
          'Click **Refresh Unity Diagnostics** to inspect: Unity CLI detection (`Detected` / `Not Detected`), version, resolved executable path, Unity Hub status, installed Editor versions and modules, active project `ProjectSettings/ProjectVersion.txt` compatibility, and safe Auth/License summaries.',
          'Check the **Project Compatibility** badge: Green (`Compatible`) means an installed Editor matches your project\'s required version; Amber (`Mismatch` or `Missing Editor`) warns you BEFORE opening so Unity never silently upgrades your project.',
          'To open your project safely in its matching Editor, click **Open in Unity Editor** (requires main-process approval).',
          'To create a new local project, click **New Local Unity Project**, choose a safe empty target folder (OS/system directories, the Workspace install directory, symlinks, and existing Unity/Git folders are blocked fail-closed), and select your Creation Profile: **Minimal Local (`--no-cloud --bare`)** (default — keeps the project purely local without cloud or extra Pipeline packages) or **Unity-Prepared Local (`--no-cloud`)** (omits `--bare` and may include Unity Pipeline tooling).',
          'To install Editors or build modules, click **Install Editor / Modules** (`unity install <version> -m <module>`); external system installs cannot be rolled back by workspace file snapshots.',
          'To run a **Unity Build**: choose a Build Target (e.g., `StandaloneWindows64` or `StandaloneLinux64`), enter an explicit Output Path inside your workspace, confirm overwrite if files already exist there, and click **Run Unity Build**.',
          'To run **Unity Tests**: click **Run Edit Mode Tests** (fast script/logic tests) or **Run Play Mode Tests** (in-scene runtime tests), approve the staged request, and inspect parsed NUnit Passed / Failed / Skipped / Inconclusive counts plus clickable source paths and raw logs.',
        ],
        warning:
          'Never Fake Passing Tests: If Unity Editor crashes, times out, or is cancelled before finishing NUnit execution, GameDev AI Workspace marks the run as Failed/Incomplete — NEVER Passed. Overwriting an existing build output ALWAYS requires explicit overwrite confirmation.',
      },
      {
        heading: 'D. Main-Process Approval Authority & RBAC Enforcement',
        bullets: [
          'Zero Renderer Approval Authority: Every consequential Unity operation is staged, cryptographically bound to the exact executable, arguments, and live project fingerprint (`ProjectVersion.txt` + `Packages/manifest.json`), and persisted in SQLite (`approval_requests`) by the Electron main process. Renderer flags like `approvalGranted` are rejected by strict Zod IPC validation.',
          'One-Time Atomic Consumption & Expiry: Approvals expire after 5 minutes, are invalidated immediately if project state or arguments drift, and are atomically consumed before the Unity process spawns so approvals cannot be replayed.',
          'Team RBAC Enforced in Main Process: Only team members with role `Owner`, `Lead`, or `Developer` may approve Unity operations. `Reviewer` members are strictly read-only and are rejected by the main process (`RBAC_REVIEWER_READ_ONLY`). AI Agents cannot self-approve (`AGENT_SELF_APPROVAL_BLOCKED`).',
          'IPC Sender & Job Ownership Verification: All 16 `unity:*` IPC channels verify the sender `webContents`, top-level `mainFrame`, and trusted origin. Cancelling a job (`Cancel Job`) verifies that the job belongs to the requested project.',
        ],
      },
      {
        heading: 'E. Optional Unity Pipeline (`com.unity.pipeline >= 0.8.0`) — Security & Side-Effect Rules',
        paragraphs: [
          'Unity Pipeline (`com.unity.pipeline`) is an **optional** advanced package that lets Unity CLI send structured commands to an already-open Unity 6.0+ Editor (including **Recompile Scripts** and **Invoke Pipeline Command**). Basic Unity CLI diagnostics, builds, and batch tests work without it.',
        ],
        bullets: [
          'Strict Minimum Version (`0.8.0+`): Requires **Unity Editor 6.0+ (`6000.0+`)** AND **`com.unity.pipeline` version `0.8.0` or later**. Earlier versions (`< 0.8.0`, prereleases below `0.8.0`, git URLs, or unknown versions) may listen on all network interfaces and are **blocked fail-closed**.',
          'Independent Localhost Socket Verification (`127.0.0.1`): GameDev AI Workspace does NOT trust CLI self-reports alone. It performs an independent OS loopback listener check (`netstat`/`ss`). If no Editor is running or localhost-only binding cannot be confirmed (`UNVERIFIED`), `localhostOnlyVerified` is `false` and Pipeline execution is disabled. Any non-loopback `--bind`, `-b`, `--host`, `--listen`, `--endpoint`, or `--url` override is blocked.',
          'Authentication Preflight (`unity auth login`): Clicking **Install com.unity.pipeline** checks that Unity CLI is authenticated first (`UNITY_AUTH_REQUIRED`). Sign in via `unity auth login` in your own terminal before approving installation.',
          'Agent Skill Side-Effect Disclosure & Separate Consent: Running `unity pipeline install` can also install Unity Agent Skills — on **Unity CLI 1.4.0+** into project-scoped directories, and on **pre-1.4.0 CLI** into your user home directory (`~/.agents/skills`). GameDev AI Workspace uses `--no-skills` when supported, or blocks installation unless you explicitly check the separate **Agent Skill installation consent** box during approval. It captures a pre-change Recovery Snapshot of `Packages/manifest.json` before running.',
          'Production Build Rule: NEVER enable the Unity Pipeline runtime server in production Player builds — Pipeline is strictly for local Editor tooling.',
          'Permanent Disablement of `unity command script eval` & Its Limitations: `unity command script eval` is **PERMANENTLY DISABLED** across all Workspace execution interfaces, generic execution, and approval paths. However, blocking `eval` alone does NOT make C# edits risk-free: any modification to `.cs` files — especially Editor scripts under `Assets/Editor/**/*.cs` — will still compile and execute code inside Unity Editor on domain reload. For this reason, `Assets/Editor/**/*.cs` writes always require explicit human approval (even in Flexible Mode) and `.cs` modifications disclose compilation and snapshot-rollback limitations.',
        ],
        commands: [
          {
            command: 'unity projects create MyGame --path C:\\Dev\\MyGame --no-cloud --bare',
            explanation: 'Minimal Local profile (default): creates a strictly local Unity project without cloud linking or automatic Pipeline scaffolding.',
          },
          {
            command: 'unity build --project C:\\Dev\\MyGame --target StandaloneWindows64 --output C:\\Dev\\MyGame\\Builds\\Win64\\Game.exe',
            explanation: 'Runs an approved, collision-checked Unity Player build.',
          },
          {
            command: 'unity test run --project C:\\Dev\\MyGame --mode editmode --format json',
            explanation: 'Runs Unity Edit Mode NUnit tests (`--mode playmode` for Play Mode) with structured output.',
          },
          {
            command: 'unity install 6000.0.32f1 -m windows-il2cpp',
            explanation: 'Installs a Unity Editor version and platform build module (Linux uses `-m linux-il2cpp` for `StandaloneLinux64`).',
          },
          {
            command: 'unity open C:\\Dev\\MyGame',
            explanation: 'Opens the Unity project in its matching installed Editor.',
          },
          {
            command: 'unity command --list --project C:\\Dev\\MyGame --format json',
            explanation: 'Discovers structured Editor commands from a localhost-verified Unity 6.0+ Editor running `com.unity.pipeline >= 0.8.0`.',
          },
        ],
      },
      {
        heading: 'F. Privileged Editor-Connected Agents, Gemini CLI & Orca Boundaries',
        paragraphs: [
          'An AI Agent connected to a live Unity Editor or local shell is a **privileged operator** running with your OS user permissions. Hiding MCP tools or UI buttons alone is NEVER sufficient security enforcement.',
        ],
        steps: [
          'Open **Top Bar → Gemini Agent** with a Unity project active. The **Unity Context Bar** shows required Unity version, CLI status, and Pipeline status.',
          'Click **Propose Unity Action** to stage one of the **five implemented Unity proposal presets**: **Run Edit Mode Tests**, **Recompile Scripts**, **Build Windows x64**, **Open Unity Editor**, or **Install Pipeline (6.0+)**.',
          'Review the staged **Unity Proposal Card** (Permission Category, exact command preview, rollback disclosure, and warnings) and click **Approve & Execute** (or **Reject**). Every execution still routes through the main-process `UnityApprovalAuthority`.',
        ],
        bullets: [
          'Gemini CLI Shell Restriction Boundary: GameDev AI Workspace NEVER reads or mutates your personal `~/.gemini/settings.json`. Unless an isolated settings file is explicitly configured via `GAMEDEV_GEMINI_ISOLATED_SETTINGS` with shell execution disabled, `shellRestrictionVerified` remains `false` (fail-closed) and autonomous Pipeline-connected Agent execution stays disallowed.',
          'Orca-Managed Execution Boundary: Orca CLI does NOT have verified Unity approval/mutation interception hooks, so Unity CLI and Unity Pipeline execution through Orca is explicitly denied (`ORCA_UNITY_EXECUTION_FORBIDDEN`).',
          'Generic Execution Hardening: `command_test` verification and generic tool execution reject raw shell interpreters (`sh`, `bash`, `cmd.exe`, `powershell`, `pwsh`), reject `--yolo` and non-localhost bind flags, and reject direct `unity command script eval` or unapproved Unity mutations. Flexible Mode NEVER auto-authorizes tasks with `command_test` or `Assets/Editor/**/*.cs` modifications.',
        ],
      },
      {
        heading: 'G. Common Unity CLI Errors & How to Recover',
        bullets: [
          '"Unity CLI Not Detected": Install the official standalone `unity` CLI on Windows 11, verify `unity --version` in PowerShell, or set `GAMEDEV_UNITY_CLI_BIN` (preferred) or `UNITY_CLI_PATH` to `unity.exe`, then click **Refresh Unity Diagnostics**.',
          '"PIPELINE_VERSION_UNSAFE" or "PIPELINE_ENDPOINT_UNVERIFIED": Upgrade `com.unity.pipeline` to `0.8.0+`, ensure the Unity 6.0+ Editor is open locally on `127.0.0.1`, and click **Refresh Unity Diagnostics**.',
          '"UNITY_AUTH_REQUIRED": Sign in via `unity auth login` in PowerShell before approving **Install com.unity.pipeline**.',
          '"UNAPPROVED_AGENT_SKILL_SIDE_EFFECT": Review the Agent Skill install path disclosure (project-scoped on CLI `1.4.0+`, `~/.agents/skills` on pre-`1.4.0`) and check the separate Agent Skill consent box if you wish to proceed, or upgrade to a CLI supporting `--no-skills`.',
          '"Editor Version Mismatch": Install the matching Editor version from `ProjectSettings/ProjectVersion.txt` via Unity Hub or **Install Editor / Modules** instead of forcing an upgrade.',
          '"Need to Undo Pipeline Package Install": Open **Bottom Panel → Recovery → Pre-Change File Snapshots** and click **Restore File** on `Packages/manifest.json`.',
        ],
      },
      {
        heading: 'H. Honest Limitations, Unverified Modes & Availability',
        bullets: [
          'Native Unity CLI & Optional Pipeline: `Available with limitations` — real execution requires Windows 11 Electron Desktop + user-installed standalone `unity` CLI + Unity Editor. Browser Preview honestly reports `Not Detected`, disables the 5 Gemini Agent Unity Action proposal presets with inline guidance, and does not simulate passing builds or tests.',
          'Windows 11 Live Verification Status: Automated security tests verify approval spoofing, IPC forgery, Pipeline version/localhost guards, and command safety using deterministic local fixtures; live end-to-end validation against a real Windows 11 Unity 6.0+ Editor requires testing on Windows 11 with Unity installed.',
          'Unverified / Unavailable Modes: Arbitrary `unity command script eval` is permanently disabled; Orca-managed Unity execution is blocked (`ORCA_UNITY_EXECUTION_FORBIDDEN`); unattended Gemini CLI Pipeline automation remains fail-closed unless an isolated shell-disabled policy is verified.',
        ],
      },
    ],
  },
  {
    id: 'chapter-o',
    code: 'Chapter O',
    title: 'Help, Settings, Modals, Utilities & Status Indicators',
    category: 'chapters',
    availability: 'Available',
    summary:
      'Complete plain-English reference for the Help & Documentation workspace, every dialog modal, every Top Bar / Inspector / Bottom Panel status badge, keyboard shortcuts, and Contextual Help tooltips.',
    body: [
      {
        heading: 'A. Using the Help & Documentation Workspace',
        bullets: [
          'Search Bar: Type any word (for example `unity pipeline`, `rollback`, `SHA-256`, `Art Bible`, or `Ctrl+S`) to filter chapters, tutorials, glossary terms, and troubleshooting tips instantly.',
          'Category Filter Tabs: Quickly switch between All sections, Operational Chapters (A–O), Practical Tutorials (1–15), Beginner Glossary & Troubleshooting, and Planned Roadmap — or use the Quick-Jump buttons (**5-Min Quickstart**, **Git Sync Guide**, **Unity CLI Guide**, **Glossary**, **Troubleshooting**).',
          'Contextual Help (`?`) Buttons: Found inside Execution, Unity CLI, Art Direction, and Animation Studio. Clicking a `?` tooltip gives a quick explanation and a direct link to open the matching Help chapter.',
          `Export \`.md\` & Print / PDF: Export the entire synchronized guide (\`${GUIDE_VERSION}\`) as a Markdown file or print/save it as a PDF for offline reading. The standalone file in the repository is \`docs/USER_GUIDE.md\`.`,
        ],
      },
      {
        heading: 'B. Every Application Modal Explained',
        bullets: [
          'Register Local Game Project Modal (Top Bar → Register Project): Lets you pick a local folder (Desktop) or virtual path (Browser Preview), name the project, and choose Unity, Unreal, or Custom engine. In Browser Preview, custom registered projects, virtual file edits, Git state, and conversations persist locally in browser `localStorage` across page reloads.',
          'Text Prompt Modal: Used when creating a new file, creating a new folder, renaming an entry, or creating a new Git branch. Inputs and errors reset cleanly on reopen, and pressing `Escape` or clicking Cancel aborts safely.',
          'Confirm File Deletion Modal: Appears before deleting any file from the Project Explorer, showing the exact path, locking against duplicate clicks, reporting any deletion errors inline, and logging the deletion in Activity Log.',
          'Confirm Destructive Action Modal: Appears before high-impact actions such as Snapshot Restore, Task Rollback, or Git Safe Revert. For your safety, **Cancel is focused by default**, pressing `Escape` or clicking outside cancels safely, affected files and warnings are listed clearly, and a single-execution lock prevents accidental double-clicks.',
          'Git Sync Approval Modal (Left Sidebar → Git): Appears before mutating Git operations (**Commit**, **Pull**, **Push**, or **Abort Merge**), summarizing branch, remote, selected files, pre-pull checkpoint protection, and requiring explicit human approval.',
          'Desktop Updates Modal (Top Bar → Updates): Shows current version, distribution (`Installed Windows 11 Setup`, `Windows Portable`, `Browser Preview`, or `Unpackaged Dev`), signing status (`Authenticode Signed` vs `Unsigned QA Build`), sanitized release notes, manual **Check for Updates**, explicit-approval **Download Update** with progress bar, **Pre-Install Safety Guards** (blocking immediate restart if unsaved editor tabs, active agent/execution/Unity tasks, or unfinished Git merges exist), optional automatic pre-update SQLite backup, and **Restart & Install** / **Install on Quit** controls.',
          `Desktop Runtime & Windows 11 Download Modal (Top Bar → Desktop/Preview button): Shows your current runtime (\`Electron Desktop\` vs \`Browser Preview\`), explains SQLite automatic upgrade migrations (\`${SQLITE_MIGRATION_RANGE_LABEL}, ${SQLITE_MIGRATION_COUNT} migrations\`), and offers the Windows 11 package download in Browser Preview.`,
        ],
      },
      {
        heading: 'C. Understanding Badges & Status Indicators',
        bullets: [
          'Top Bar Numeric Counters: Blue `(N)` on `Execution` = active tasks; Amber `(N)` on `Approvals` = pending AI operations awaiting your review; Amber `(N)` on `Team` = active conflict alerts.',
          'Availability Badges in Help: Green `Available` = ready to use now; Amber `Available with limitations` = working with noted runtime/environment caveats; Blue `Requires external configuration or credentials` = needs external CLI/key setup; Slate `Planned / Not yet implemented` = future roadmap only.',
          'Approval Operation Statuses: `pending` (waiting for you), `applied` (written to disk), `rejected` (discarded), `restored` (single file restored via snapshot), `reverted` (undone via task rollback).',
          'Right Inspector SHA-256 Digest: Genuine 64-character cryptographic fingerprint computed with Node crypto on Desktop and Web Crypto API in Browser Preview (or honestly reports unavailable if Web Crypto is missing).',
        ],
      },
      {
        heading: 'D. Keyboard Shortcuts & Accessibility',
        bullets: [
          '`Ctrl+S` (Windows/Linux) or `Cmd+S` (macOS): Save the active file in the Monaco Code Editor with SHA-256 conflict protection.',
          '`Escape`: Safely closes open modals and menus without triggering destructive actions.',
          'Persian / RTL & Mixed Language: Supported automatically in Gemini Agent prose while isolating code, commands, and file paths in left-to-right spans.',
        ],
      },
    ],
  },

  // =========================================================================
  // PRACTICAL TUTORIALS (1 – 15)
  // =========================================================================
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
          'In the Right Inspector (File Info tab), click "Attach File to Agent Context" to bind the active script to your agent context and switch automatically to the Gemini Agent view.',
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
          'Verified decision is recorded in Execution History and Bottom Panel → Activity Log.',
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
          'Click "Rollback Task" and review the Destructive Action confirmation dialog.',
          'Files untouched since the task ran are cleanly restored (or deleted if newly created by the task). Any file you edited afterward is automatically preserved and listed in the rollback summary.',
          'For single-file recovery outside the Execution view, open Bottom Panel → Recovery and click "Restore File" on any individual file snapshot.',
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
          'Approval Queue badge updated honestly to `restored` or `reverted`.',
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
        bullets: ['An active project is open in GameDev AI Workspace.'],
      },
      {
        heading: 'Step-by-Step Instructions',
        steps: [
          'Click "Team" in the Top Bar to open the Team Workspace.',
          'In Team → Members, add a teammate with their role (Owner, Lead, Developer, or Reviewer) and personal agent name.',
          'Switch to Team → Shared Knowledge and add an architectural decision (e.g., "Movement uses fixed-step 60Hz accumulation") and click Pin so team Gemini CLI sessions receive it as shared context.',
          'Open a shared script in the Editor and click "Claim File for Active Agent" in Right Inspector → File Info. Your claim is immediately visible across the team.',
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
          'Choose 2D Frame-by-Frame, Preset WALK, 6 frames, 12 FPS, 64x64, Loop enabled, and select either `gemini_cloud_image` (requires server `GEMINI_API_KEY`) or the clearly badged `local_test_fixture_2d` adapter.',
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
          'Use Compare With to inspect Revision 2 alongside Revision 1, verify `canApprove = true`, and click Approve Version.',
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
          'Open Animation Studio → Unity Export, select your human-approved revision, configure destination folder, PPU, FilterMode, FPS, and click Plan Unity Import.',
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
          'Selecting a provider spec missing a mandatory constraint marks the contract BLOCKED and requires an explicit Authorized Alternative note before approval. Paid cloud generation requires configured provider credentials and explicit job approval.',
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
          'Verify in Lineage & History that the new revision links `replayedFromOperationId` while Generation Job count stays unchanged.',
        ],
        checklist: [
          'New revision generated locally with $0 additional cloud cost.',
          'replayedFromOperationId recorded and raw files preserved untouched.',
        ],
      },
    ],
  },
  {
    id: 'tutorial-13',
    code: 'Tutorial 13',
    title: 'Check Unity CLI Diagnostics, Run Edit Mode Tests & Safely Build a Unity Project',
    category: 'tutorials',
    availability: 'Available with limitations',
    summary:
      'Beginner end-to-end walkthrough for inspecting Unity CLI readiness, checking ProjectVersion.txt compatibility, running Edit Mode NUnit tests, running a collision-checked Unity Build, and approving a Gemini Agent Unity proposal.',
    body: [
      {
        heading: 'Prerequisites',
        bullets: [
          'A Unity project is registered and selected (containing `Assets/` and `ProjectSettings/ProjectVersion.txt`).',
          'For real local builds/tests: Windows 11 Electron Desktop with standalone `unity` CLI and a matching Unity Editor installed. (In Browser Preview, diagnostics honestly show `Not Detected` while letting you inspect project version metadata.)',
        ],
      },
      {
        heading: 'Step-by-Step Instructions',
        steps: [
          'Open **Top Bar → Execution** and switch to the **Unity CLI** tab.',
          'Click **Refresh Unity Diagnostics** and review four key items: CLI status (`Detected` + version), Installed Editors, Project Compatibility (`ProjectVersion.txt`), and Safe Auth/License Summary.',
          'Scroll to **Unity Test Runner** and click **Run Edit Mode Tests** (or **Run Play Mode Tests**), confirming the main-process approval dialog. Inspect the NUnit Passed / Failed / Skipped / Inconclusive summary and any source-file error links.',
          'Scroll to **Unity Build Workflow**, select your target (e.g., `StandaloneWindows64`), enter a clean Output Path (e.g., `Builds/Windows64/Game.exe`), confirm overwrite protection if files already exist there, and click **Run Unity Build**.',
          'Switch to **Top Bar → Gemini Agent**, check the **Unity Context Bar**, click **Propose Unity Action**, stage one of the five presets (such as **Run Edit Mode Tests**), inspect its permission badge and exact command preview, and click **Approve & Execute** (or **Reject** to cancel).',
        ],
        warning:
          'Never skip checking Editor version compatibility or overwrite warnings. If you also want to control a running Unity 6.0+ Editor via Optional Unity Pipeline (`com.unity.pipeline >= 0.8.0`), sign in via `unity auth login` first, review the automatic pre-change `Packages/manifest.json` snapshot and Agent Skill side-effect disclosure, and verify OS-confirmed localhost (`127.0.0.1`) binding.',
      },
      {
        heading: 'Success Checklist',
        checklist: [
          'Unity CLI version, installed Editors, and `ProjectVersion.txt` compatibility verified.',
          'Edit Mode tests completed with honest NUnit counts (incomplete/crashed runs never marked passed).',
          'Build output written to chosen path without silently overwriting earlier builds.',
          'Gemini Agent Unity proposal reviewed and explicitly approved or rejected by a human.',
        ],
      },
    ],
  },
  {
    id: 'tutorial-14',
    code: 'Tutorial 14',
    title: 'Complete Beginner Quickstart: First Launch to Safe Edit & Snapshot Recovery',
    category: 'tutorials',
    availability: 'Available',
    summary:
      'Zero-experience 5-minute walkthrough: inspect your project, edit and save a script with Ctrl+S, approve a sample change, and undo it safely with Recovery Snapshots.',
    body: [
      {
        heading: 'Step-by-Step Beginner Walkthrough',
        steps: [
          'Check the Top Bar runtime button (`Electron Desktop` or `Browser Preview`) so you know whether you are working on your real disk or the safe preview sandbox.',
          'In **Left Sidebar → Explorer**, open `Assets/Scripts/PlayerMovementController.cs`. Notice Right Inspector → File Info displays its language, size, and 64-character SHA-256 fingerprint.',
          'Add a harmless comment line (e.g., `// Checked in Beginner Quickstart`) and press `Ctrl+S` (or `Cmd+S` on macOS). Confirm the unsaved dot clears.',
          'Open **Top Bar → Approvals** (or Right Inspector → Approvals), click **Diff** on a pending proposal to inspect green added lines and red removed lines, then click **Approve**.',
          'Open **Bottom Panel → Recovery** to see the pre-change snapshot that was saved automatically right before the edit applied.',
          'Click **Restore File** on that snapshot, read the Destructive Action confirmation dialog (notice **Cancel** is safely focused by default), and click the confirm button. Check **Top Bar → Approvals** to see the operation badge updated honestly to `restored`.',
        ],
        checklist: [
          'Opened and saved a script using Ctrl+S / Cmd+S.',
          'Reviewed a Diff before clicking Approve.',
          'Restored a file safely from Bottom Panel → Recovery and verified synchronized status.',
        ],
      },
    ],
  },
  {
    id: 'tutorial-15',
    code: 'Tutorial 15',
    title: 'Full Git Remote Sync, Selective Commits & Conflict Resolution',
    category: 'tutorials',
    availability: 'Available with limitations',
    summary:
      'Practical end-to-end guide for the Git Remote Sync workflow: connecting a remote, automatic Fetch status checks, selective file commits, approval-gated Pull & Push with automatic safety checkpoints, and guided Merge Conflict resolution.',
    body: [
      {
        heading: 'What This Feature Does',
        paragraphs: [
          'The **Git Remote Sync** workflow in **Left Sidebar → Git** lets you keep your game project synchronized with a remote Git repository (such as GitHub, GitLab, or Bitbucket) without leaving the workspace or risking silent history overwrites. Read-only status checks (`git fetch`) run automatically, while every state-changing action (**Commit**, **Pull**, **Push**, and **Abort Merge**) pauses for explicit human confirmation inside the **Git Sync Approval Modal**.',
        ],
        bullets: [
          '**Automatic Read-Only Fetch**: Checks remote tracking status on project open, when the window regains focus, and every 2 minutes, updating the `ahead · behind` counters without mutating your working tree.',
          '**Selective Commits**: Check or uncheck individual changed files (`M`, `A`, `D`, `?`) before opening **Review & Commit** so unrelated local work stays untouched.',
          '**Safe Pull with Pre-Pull Checkpoint**: Before running `git pull`, the backend records a non-destructive Git checkpoint (`refs/gamedev-ai/checkpoints/...`) so you always have a clean recovery anchor.',
          '**Safe Push (No Force-Push)**: Pushes only the active branch (setting `-u` upstream automatically if needed), refuses to push when local history is behind remote, and never uses `--force`.',
          '**Guided Conflict Resolution**: Detects unmerged paths, lets you open conflicted files straight in the Monaco editor, validates that `<<<<<<<`, `=======`, and `>>>>>>>` markers are actually removed before allowing **Resolved**, or lets you cancel cleanly with approval-gated **Abort Merge**.',
        ],
      },
      {
        heading: 'Prerequisites',
        bullets: [
          '**Electron Desktop**: Git installed and available on your system `PATH` (verify with `git --version` in PowerShell or Terminal).',
          '**Remote Authentication** (`Requires external configuration or credentials`): Configure your workstation\'s SSH key or Git Credential Manager (`git credential-manager`) for GitHub/GitLab/Bitbucket before pulling or pushing. Embedded credentials inside remote URLs are redacted automatically before display or logging.',
          '**Initialized Repository**: Your project folder must be a Git repository (click **Initialize Git Repository** in **Left Sidebar → Git** if it is not yet initialized).',
          '**Browser Preview Note**: Browser Preview includes an interactive simulated Git repository (`origin`, `ahead / behind`, Pull, Push, and Merge Conflict simulation) persisted in `localStorage` so you can practice every step safely without touching a real remote.',
        ],
      },
      {
        heading: 'Step-by-Step: Daily Sync Workflow (Connect → Fetch → Commit → Pull → Push)',
        steps: [
          'Open **Left Sidebar → Git**. If your project is not yet a Git repository, click **Initialize Git Repository**.',
          'In the **Remote Sync** card, click **Connect Remote** (or **Edit**), enter the remote name (`origin`) and repository HTTPS or SSH URL, and save. Confirm the sanitized URL appears in the card.',
          'Click **Fetch** anytime for an immediate read-only refresh (or let the 2-minute / window-focus auto-fetch keep status current). Inspect the `↑ ahead · ↓ behind` counters to see whether your branch has outgoing or incoming commits.',
          'In **Changed Files**, review modified (`M`), added (`A`), deleted (`D`), or untracked (`?`) entries. Toggle file checkboxes to choose exactly which files belong in this commit (or use **Select All** / **Clear**).',
          'Type a clear commit message (for example `Fix player coyote-time jump reset`), click **Review & Commit**, verify the exact file list inside the **Git Sync Approval Modal**, and click **Approve & Commit**.',
          'If your branch is behind remote (`↓ behind > 0`), click **Pull**, confirm inside the **Git Sync Approval Modal**, and verify the pre-pull checkpoint notice appears in **Bottom Panel → Recovery / Output**.',
          'Once your branch is up to date with remote (`↓ behind = 0`) and has local commits (`↑ ahead > 0`), click **Push**, review the branch/remote summary in the approval modal, and click **Approve & Push**.',
        ],
      },
      {
        heading: 'Step-by-Step: Resolving a Merge Conflict Safely',
        steps: [
          'If a Pull encounters conflicting edits on the same lines, the **Merge Conflicts** banner appears automatically in **Left Sidebar → Git** listing every conflicted file.',
          'Click **Open** next to a conflicted file to open it directly in the **Code Editor**.',
          'Locate the Git conflict markers (`<<<<<<<`, `=======`, `>>>>>>>`), keep the correct code, delete all marker lines, and save with `Ctrl+S` (or `Cmd+S`).',
          'Return to **Left Sidebar → Git** and click **Resolved** next to that file. The workspace re-reads the file on disk and stages it ONLY if zero conflict markers remain.',
          'After every conflicted file is resolved, enter a merge commit message and approve **Review & Commit** to complete the merge — OR click **Abort Merge** and confirm in the approval modal to cancel the merge cleanly and return to your pre-pull state.',
        ],
        warning:
          'Never force-push or delete a dirty repository to bypass a merge conflict. If you are unsure how to merge a teammate\'s C# or Unity scene change, use **Abort Merge** first and coordinate in **Top Bar → Team**.',
      },
      {
        heading: 'Common Issues & How to Fix Them',
        bullets: [
          '**Review & Commit button is disabled**: Either zero files are checked in Changed Files or the commit message is empty/whitespace. Check at least one file and enter a non-empty message.',
          '**Push is blocked while behind remote**: Your local branch is missing remote commits (`↓ behind > 0`). Run **Pull** first, resolve any conflicts if prompted, and then click **Push**.',
          '**Mark Resolved is rejected with "Conflict markers still present"**: One or more `<<<<<<<`, `=======`, or `>>>>>>>` lines are still in the file or the file has unsaved edits in the editor. Remove all markers, press `Ctrl+S`, and click **Resolved** again.',
          '**Fetch / Pull / Push fails with authentication or timeout error**: The workspace runs Git non-interactively (`GIT_TERMINAL_PROMPT=0`) so it never hangs on hidden password prompts. Verify your SSH key (`ssh -T git@github.com`) or sign in via Git Credential Manager in PowerShell/Terminal, then retry.',
          '**Pull blocked due to uncommitted local edits**: Commit your local changes first (or discard unintended edits) so incoming remote changes cannot overwrite unsaved work.',
        ],
      },
      {
        heading: 'Success Checklist',
        checklist: [
          'Remote `origin` connected and sanitized URL visible in Left Sidebar → Git.',
          'Automatic or manual Fetch updated `ahead · behind` counters without mutating local files.',
          'Selected files committed through the explicit Git Sync Approval Modal.',
          'Pull recorded an automatic pre-pull checkpoint and Push completed without `--force`.',
          'Any merge conflict was either cleanly resolved (zero markers remaining) or safely aborted.',
        ],
      },
    ],
  },

  // =========================================================================
  // BEGINNER REFERENCE: GLOSSARY & TROUBLESHOOTING
  // =========================================================================
  {
    id: 'glossary',
    code: 'Glossary',
    title: 'Plain-English Beginner Glossary',
    category: 'reference',
    availability: 'Available',
    summary:
      'Every technical term used in GameDev AI Workspace — Unity CLI, Unity Pipeline, Git, Snapshots, SHA-256, Approvals, Task Contracts, Worktrees, RBAC, and Art Bible — explained in plain everyday language.',
    body: [
      {
        heading: 'Workspace, Files & Safety Terms',
        bullets: [
          'Project Root: The top folder of your game project. For Unity, this is the folder that contains `Assets/` and `ProjectSettings/`.',
          'SHA-256 Digest / Fingerprint: A unique 64-character digital seal calculated from a file\'s exact contents. If even one letter changes, the SHA-256 changes — this lets the app detect unexpected edits before saving or running a plan.',
          'Approval Gate: A mandatory pause where the app shows you what will happen (exact files, diffs, or Unity commands) and waits for a human click before executing.',
          'Pre-Change Snapshot: A saved copy of a file captured automatically right before an approved AI edit or Unity package change runs, stored in SQLite so you can click "Restore File" to undo it.',
          'Git Checkpoint: A non-destructive Git safety bookmark (`refs/gamedev-ai/checkpoints/...`) created without disturbing your current working files.',
          'Git Worktree: A separate linked folder checked out to a different Git branch so two tasks do not collide in the same directory. It isolates files, NOT security permissions.',
          'RBAC (Role-Based Access Control): Permission rules enforced by the backend based on your team role (`Owner`, `Lead`, `Developer`, or read-only `Reviewer`).',
        ],
      },
      {
        heading: 'AI Agent & Execution Terms',
        bullets: [
          'Gemini CLI (`@google/gemini-cli`): Google\'s official command-line tool for talking to Gemini models using your own local sign-in.',
          'Native Agent Bridge: GameDev AI Workspace\'s built-in execution provider that runs Gemini CLI locally with `FULL` approval enforcement.',
          'Orca-managed Agent: An optional external execution provider using Orca CLI (`>= 0.5.0`); stays fail-closed unless verified mutation hooks exist.',
          'Task Contract & Execution Plan: A structured checklist describing a task\'s goal, target files, steps, seed, and verification rules before any code runs.',
          'Operation Replay vs Task Re-execution: Replay repeats recorded local steps on the exact same baseline (zero AI cost); Re-execution starts a fresh AI attempt requiring fresh approval.',
          'Telemetry Provenance: An honest label showing whether a token count came from the AI provider (`Provider-Reported`), local calculation (`Locally Estimated`), or artifact heuristics (`Workflow Proxy`).',
        ],
      },
      {
        heading: 'Unity & Art Direction Terms',
        bullets: [
          'Standalone Unity CLI (`unity`): Unity\'s official experimental command-line executable for inspecting Editors, managing local projects (`--no-cloud`), running builds, and running NUnit tests.',
          '`ProjectSettings/ProjectVersion.txt`: The file inside every Unity project that tells you the exact Unity Editor version (e.g., `6000.0.32f1` or `2022.3.20f1`) the project expects.',
          '`Packages/manifest.json`: The JSON file listing which Unity packages (such as `com.unity.2d.animation` or optional `com.unity.pipeline`) are installed in your Unity project.',
          'Unity Pipeline (`com.unity.pipeline`): An optional Unity 6.0+ package that lets Unity CLI send structured commands to a running Unity Editor over `localhost` (`127.0.0.1`) only.',
          'Edit Mode vs Play Mode Tests: Edit Mode tests check C# logic quickly without pressing Play; Play Mode tests start Unity gameplay loops and scenes.',
          'Art Bible & Asset Production Contract: Your Art Bible sets studio-wide visual rules; a Contract locks a specific asset to exact Art Bible, Reference, Profile, and Recipe versions.',
        ],
      },
    ],
  },
  {
    id: 'troubleshooting',
    code: 'Troubleshooting',
    title: 'Beginner Troubleshooting & Safe Recovery Playbook',
    category: 'reference',
    availability: 'Available',
    summary:
      'Step-by-step diagnosis for the most common issues across Desktop startup, Gemini CLI, Code Editor saves, Blocked tasks, Git commits, Unity CLI, Unity Pipeline, and Animation Studio — plus when NOT to retry.',
    body: [
      {
        heading: '1. Startup, Runtime & Gemini CLI Issues',
        bullets: [
          'Symptom: Top Bar says "Browser Preview" and local folders/CLIs cannot be found → Cause: You are running inside a web browser instead of the Electron Desktop app. Fix: Click "Download PC (.zip)" or launch your installed Windows Desktop `.exe`.',
          'Symptom: Right Inspector says Gemini CLI "Not Connected" → Cause: `@google/gemini-cli` is missing from PATH or not signed in. Fix: Run `npm install -g @google/gemini-cli`, run `gemini` once to sign in, verify `gemini --version`, and restart Desktop.',
          'Symptom: Error mentioning a retired Gemini model → Fix: Switch the active model in Gemini Agent or update `@google/gemini-cli` (`npm install -g @google/gemini-cli@latest`).',
        ],
      },
      {
        heading: '2. Editor, Approvals, Execution & Recovery Issues',
        bullets: [
          'Symptom: Saving in Editor fails with a SHA-256 mismatch → Cause: Another app modified the file on disk. Fix: Copy your edits, reload the file, and re-apply cleanly so external changes are not lost.',
          'Symptom: Execution task is `BLOCKED` → Cause: External file drift after approval, teammate file claim, or unavailable verification tool. Fix: Click "Check External Changes", inspect the diff, then click "Revalidate & Rebaseline" or "Cancel".',
          'Symptom: Approve button is disabled → Cause: Active team member is `Reviewer` (read-only), or a sensitive-operation checkbox is unchecked, or a Visual Consistency Validator check failed (`canApprove = false`).',
          'Symptom: Want to undo an edit safely → Fix: Open Bottom Panel → Recovery and click "Restore File" (single file) or "Rollback Task" (entire task). Later manual edits to other files stay protected.',
        ],
      },
      {
        heading: '3. Git & Unity CLI / Pipeline Issues',
        bullets: [
          'Symptom: Git "Review & Commit" button stays disabled → Cause: No files are checked in Changed Files or the commit message is empty/whitespace. Fix: Select at least one changed file and type a descriptive commit message.',
          'Symptom: Git "Push" is blocked while behind remote → Cause: Remote has newer commits (`↓ behind > 0`) and safe push never uses `--force`. Fix: Click "Pull" (which creates an automatic pre-pull checkpoint), resolve any conflicts, then click "Push".',
          'Symptom: Git "Resolved" button rejects a conflicted file → Cause: `<<<<<<<`, `=======`, or `>>>>>>>` markers still exist in the saved file on disk. Fix: Remove every marker in the Code Editor, press `Ctrl+S`, then click "Resolved" again (or click "Abort Merge" to cancel safely).',
          'Symptom: Git Fetch / Pull / Push reports an authentication or credential error → Cause: Non-interactive Git (`GIT_TERMINAL_PROMPT=0`) cannot pop up terminal password prompts. Fix: Sign in once via Git Credential Manager or verify your SSH key (`ssh -T git@github.com`) in PowerShell/Terminal, then click "Fetch" again.',
          'Symptom: Unity CLI shows "Not Detected" → Fix: Install the official standalone `unity` CLI on Windows 11, verify `unity --version` in PowerShell, or set `GAMEDEV_UNITY_CLI_BIN` (preferred) / `UNITY_CLI_PATH`, then click "Refresh Unity Diagnostics".',
          'Symptom: Unity Build stops with "Output path already exists" → Cause: Built-in overwrite guard protecting an earlier build. Fix: Pick a fresh folder name OR explicitly tick overwrite confirmation if you intend to replace the previous build.',
          'Symptom: Unity Test run ended early or Editor crashed → Status is honestly marked Failed/Incomplete (never Passed). Open the preserved raw log in Execution → Unity CLI to inspect compiler or Editor crash lines.',
          'Symptom: Unity Pipeline install or command rejected → Cause: Project Editor version is below Unity 6.0 (`6000.0`), `com.unity.pipeline` is below `0.8.0`, `unity auth` is not signed in, Agent Skill consent was not granted, localhost socket verification is `UNVERIFIED`, or active role is read-only `Reviewer`. Fix: Sign in via `unity auth login`, upgrade to `com.unity.pipeline >= 0.8.0`, verify localhost Editor connection, or use standard Unity CLI Builds/Tests.',
        ],
        warning:
          'When NOT to Blindly Retry: Do NOT repeatedly re-run a failed paid cloud generation job, a failed Unity Editor upgrade, or a failed Git merge without first reading the error message in Bottom Panel → Output or Activity Log. Retrying without fixing the cause can waste cloud budget or leave half-finished build folders.',
      },
    ],
  },

  // =========================================================================
  // PLANNED ROADMAP (HONEST DISCLOSURE)
  // =========================================================================
  {
    id: 'roadmap-p56',
    code: 'Global Phase 7',
    title: 'Remaining Planned Subsystems (Not Yet Implemented)',
    category: 'roadmap',
    availability: 'Planned / Not yet implemented',
    summary: `Honest roadmap status for upcoming Global Phase 7 and deferred capabilities. None of these features are active in ${GUIDE_VERSION}.`,
    body: [
      {
        heading: 'Upcoming / Deferred Capabilities (Strictly Gated)',
        bullets: [
          'VFX & Environment Animation Module (Flipbooks, Textures, Shaders, Unity Particle System Export): Planned / Not yet implemented — Global Phase 7.',
          'Advanced Organization Recipe Library, Cross-Category Recipe Composition & Cost Analytics: Planned / Not yet implemented — Global Phase 7.',
          'Token Benchmark Suite D (Blender Integration): Deferred until a real Blender integration exists.',
          'Desktop Auto-Updater Signed Production Releases: In-app update detection, Top Bar indicator, Desktop Updates modal, pre-install safety guards, SQLite backup, and the Windows 11 GitHub Actions `v*` release workflow (`.github/workflows/release.yml` publishing NSIS Setup, `.blockmap`, `latest.yml`, Portable `.exe`, and `SHA256SUMS.txt`) are implemented (`Available with limitations` — see `docs/RELEASE_AND_AUTO_UPDATE.md`). Builds remain `Unsigned QA Build` until Windows Authenticode secrets (`WIN_CSC_LINK` / `WIN_CSC_KEY_PASSWORD`) are configured in GitHub Actions.',
        ],
      },
    ],
  },
];

function renderFormattedInlineText(text: string): ReactNode[] {
  const tokens: ReactNode[] = [];
  const regex = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      tokens.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      tokens.push(
        <strong key={`b-${key++}`} className="font-semibold text-slate-100">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith('`') && token.endsWith('`')) {
      tokens.push(
        <code
          key={`c-${key++}`}
          dir="ltr"
          className="font-mono text-[11px] px-1 py-0.5 rounded bg-[#0e1116] border border-[#252d3d] text-slate-200"
        >
          {token.slice(1, -1)}
        </code>,
      );
    }
    lastIndex = regex.lastIndex;
  }

  if (lastIndex < text.length) {
    tokens.push(text.slice(lastIndex));
  }
  return tokens;
}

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
      if (block.commands) {
        for (const cmd of block.commands) {
          lines.push('```bash');
          lines.push(cmd.command);
          lines.push('```');
          lines.push(`_${cmd.explanation}_`);
          lines.push('');
        }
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

type CategoryFilter = 'all' | GuideCategory;

export function HelpDocumentationWorkspace({ initialTopicId }: HelpDocumentationWorkspaceProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('all');
  const [activeId, setActiveId] = useState<string>(initialTopicId || 'chapter-a');

  useEffect(() => {
    if (initialTopicId && GUIDE_SECTIONS.some((s) => s.id === initialTopicId)) {
      setActiveId(initialTopicId);
      setCategoryFilter('all');
    }
  }, [initialTopicId]);

  const filteredSections = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return GUIDE_SECTIONS.filter((sec) => {
      if (categoryFilter !== 'all' && sec.category !== categoryFilter) {
        return false;
      }
      if (!q) return true;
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
          (b.commands ?? []).some(
            (c) => c.command.toLowerCase().includes(q) || c.explanation.toLowerCase().includes(q),
          ) ||
          (b.warning ?? '').toLowerCase().includes(q),
      );
    });
  }, [searchQuery, categoryFilter]);

  const activeSection = useMemo(() => {
    return (
      filteredSections.find((s) => s.id === activeId) ??
      (categoryFilter === 'all' ? GUIDE_SECTIONS.find((s) => s.id === activeId) : undefined) ??
      filteredSections[0] ??
      GUIDE_SECTIONS[0]
    );
  }, [filteredSections, activeId, categoryFilter]);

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

  const jumpToTopic = (topicId: string) => {
    setCategoryFilter('all');
    setSearchQuery('');
    setActiveId(topicId);
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-[#0e1116] overflow-hidden">
      {/* Header */}
      <div className="px-4 py-2.5 bg-[#141821] border-b border-[#252d3d] flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <BookOpen className="w-4 h-4 text-blue-400 shrink-0" aria-hidden="true" />
          <h2 className="text-xs font-semibold text-slate-100">Help &amp; Beginner Operational User Guide</h2>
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
              placeholder="Search chapters, Unity CLI, glossary..."
              aria-label="Search User Guide"
              className="pl-8 pr-2.5 py-1 text-xs bg-[#0e1116] border border-[#252d3d] rounded text-slate-100 placeholder:text-slate-500 w-60 focus:border-blue-500 focus:outline-none"
            />
          </div>

          <button
            type="button"
            onClick={handleExportMarkdown}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs text-slate-200 bg-[#19202e] hover:bg-[#232d40] border border-[#252d3d] rounded transition-colors whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            Export .md
          </button>

          <button
            type="button"
            onClick={handlePrintPdf}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs text-slate-200 bg-[#19202e] hover:bg-[#232d40] border border-[#252d3d] rounded transition-colors whitespace-nowrap"
          >
            <Printer className="w-3.5 h-3.5" aria-hidden="true" />
            Print / PDF
          </button>
        </div>
      </div>

      {/* Honest Documentation & Quick-Jump Bar */}
      <div className="px-4 py-1.5 bg-[#121722] border-b border-[#252d3d] flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <Info className="w-3.5 h-3.5 text-blue-400 shrink-0" aria-hidden="true" />
          <span>
            Standalone guide: <span className="font-mono text-slate-300">docs/USER_GUIDE.md</span> · Every feature carries its real availability status.
          </span>
        </div>
        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            type="button"
            onClick={() => jumpToTopic('tutorial-14')}
            className="px-2 py-0.5 text-[11px] rounded bg-[#182133] hover:bg-[#202d45] text-blue-300 border border-[#283956] whitespace-nowrap"
          >
            5-Min Quickstart
          </button>
          <button
            type="button"
            onClick={() => jumpToTopic('tutorial-15')}
            className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] rounded bg-[#182133] hover:bg-[#202d45] text-sky-300 border border-sky-900/60 whitespace-nowrap"
          >
            <GitBranch className="w-3 h-3" aria-hidden="true" />
            Git Sync Guide
          </button>
          <button
            type="button"
            onClick={() => jumpToTopic('chapter-n')}
            className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] rounded bg-[#182133] hover:bg-[#202d45] text-emerald-300 border border-emerald-900/60 whitespace-nowrap"
          >
            <Terminal className="w-3 h-3" aria-hidden="true" />
            Unity CLI Guide
          </button>
          <button
            type="button"
            onClick={() => jumpToTopic('glossary')}
            className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] rounded bg-[#19202e] hover:bg-[#232d40] text-slate-200 border border-[#252d3d] whitespace-nowrap"
          >
            <HelpCircle className="w-3 h-3" aria-hidden="true" />
            Glossary
          </button>
          <button
            type="button"
            onClick={() => jumpToTopic('troubleshooting')}
            className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] rounded bg-[#19202e] hover:bg-[#232d40] text-amber-300 border border-amber-900/60 whitespace-nowrap"
          >
            <LifeBuoy className="w-3 h-3" aria-hidden="true" />
            Troubleshooting
          </button>
        </div>
      </div>

      {/* Category Filter Strip */}
      <div
        role="tablist"
        aria-label="Filter guide sections"
        className="px-4 py-1.5 bg-[#10141d] border-b border-[#252d3d] flex flex-wrap items-center gap-1.5 shrink-0"
      >
        {(
          [
            { id: 'all', label: 'All Sections' },
            { id: 'chapters', label: 'Chapters (A–O)' },
            { id: 'tutorials', label: 'Tutorials (1–15)' },
            { id: 'reference', label: 'Glossary & Troubleshooting' },
            { id: 'roadmap', label: 'Planned Roadmap' },
          ] as const
        ).map((tab) => {
          const active = categoryFilter === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setCategoryFilter(tab.id)}
              className={`px-2.5 py-1 text-[11px] font-medium rounded border whitespace-nowrap transition-colors ${
                active
                  ? 'bg-[#172133] border-blue-500/60 text-slate-100'
                  : 'bg-transparent border-transparent text-slate-400 hover:bg-[#161c28] hover:text-slate-200'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Two-Column Guide Reader */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* Table of Contents */}
        <aside
          aria-label="User Guide table of contents"
          className="w-48 xl:w-64 shrink-0 border-r border-[#252d3d] bg-[#11151e] overflow-y-auto p-3 space-y-4"
        >
          {(['chapters', 'tutorials', 'reference', 'roadmap'] as const).map((group) => {
            const items = filteredSections.filter((s) => s.category === group);
            if (items.length === 0) return null;
            return (
              <div key={group} className="space-y-1">
                <div className="px-2 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                  {group === 'chapters'
                    ? 'Operational Chapters (A–O)'
                    : group === 'tutorials'
                      ? 'Practical Tutorials (1–14)'
                      : group === 'reference'
                        ? 'Beginner Reference'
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
                <p className="text-xs text-slate-300 leading-relaxed">{renderFormattedInlineText(activeSection.summary)}</p>
              </header>

              <div className="space-y-5">
                {activeSection.body.map((block) => (
                  <section
                    key={block.heading}
                    className="p-4 bg-[#141821] border border-[#252d3d] rounded-md space-y-3"
                  >
                    <h3 className="text-xs font-semibold text-slate-100 flex items-center gap-2">
                      <ShieldCheck className="w-3.5 h-3.5 text-blue-400 shrink-0" aria-hidden="true" />
                      {renderFormattedInlineText(block.heading)}
                    </h3>

                    {(block.paragraphs ?? []).map((p, idx) => (
                      <p key={idx} className="text-xs text-slate-300 leading-relaxed">
                        {renderFormattedInlineText(p)}
                      </p>
                    ))}

                    {block.steps && (
                      <ol className="list-decimal list-inside space-y-1.5 text-xs text-slate-200 leading-relaxed">
                        {block.steps.map((step, idx) => (
                          <li key={idx} className="pl-1">
                            {renderFormattedInlineText(step)}
                          </li>
                        ))}
                      </ol>
                    )}

                    {block.bullets && (
                      <ul className="list-disc list-inside space-y-1.5 text-xs text-slate-300 leading-relaxed">
                        {block.bullets.map((b, idx) => (
                          <li key={idx}>{renderFormattedInlineText(b)}</li>
                        ))}
                      </ul>
                    )}

                    {block.commands && (
                      <div className="space-y-2 pt-1">
                        {block.commands.map((cmd, idx) => (
                          <div
                            key={idx}
                            className="p-2.5 bg-[#0e1116] border border-[#252d3d] rounded space-y-1"
                          >
                            <code
                              dir="ltr"
                              className="block font-mono text-[11px] text-emerald-300 break-all"
                            >
                              {cmd.command}
                            </code>
                            <p className="text-[11px] text-slate-400 leading-relaxed">
                              {renderFormattedInlineText(cmd.explanation)}
                            </p>
                          </div>
                        ))}
                      </div>
                    )}

                    {block.warning && (
                      <div className="p-2.5 bg-amber-950/40 border border-amber-800/60 rounded flex items-start gap-2 text-xs text-amber-200 leading-relaxed">
                        <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
                        <span>{renderFormattedInlineText(block.warning)}</span>
                      </div>
                    )}

                    {block.checklist && (
                      <div className="space-y-1.5 pt-1">
                        {block.checklist.map((item, idx) => (
                          <div key={idx} className="flex items-center gap-2 text-xs text-emerald-300">
                            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                            <span>{renderFormattedInlineText(item)}</span>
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
