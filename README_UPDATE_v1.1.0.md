# GameDev AI Workspace — v1.1.0 Update README

**Release:** `v1.1.0` (Incremental Update over `v1.0.0`)  
**Feature:** Multi-Agent Team Collaboration  
**Compatibility:** 100% backward-compatible with `v1.0.0` (preserves all existing projects, chats, approvals, snapshots, and Git history)

---

## Overview

Version `1.1.0` extends **GameDev AI Workspace** with **Multi-Agent Team Collaboration** while preserving every existing feature, screen, and safety gate from `v1.0.0`. Multiple developers can now collaborate on the same Unity or Unreal project while each teammate runs their own independent, locally authenticated Gemini CLI agent—with zero shared credentials.

---

## What's New in v1.1.0

### 1. Team Workspace & Live Activity Visibility
- Added a **Team** mode in the top navigation bar and a **Team Collaboration** rail section in the left sidebar.
- View active teammates, their independent Gemini CLI agents, assigned Git branches, active tasks, and claimed files at a glance.
- Added a filterable **Team-Wide Activity Feed** (filter by `All`, `Agents`, `Humans`, or `Sync`) plus a dedicated **Team Feed** tab in the bottom panel alongside the existing `Activity Log`, `Recovery`, `Git Status`, and `Output` tabs.

### 2. Team Members, Roles & Independent Gemini CLI Agents
- Manage team rosters with role-based permissions (`owner`, `lead`, `developer`, `reviewer`).
- Track each teammate's independent local Gemini CLI agent (`agentName`, active model, live status such as `idle`, `analyzing`, `proposing`, `syncing`, `offline`, and active Git branch).
- Every teammate continues to authenticate their own local Gemini CLI on their own PC—no API keys or user credentials are ever shared or stored in SQLite.

### 3. Soft File Claims & Engine Conflict Detection
- Teammates and agents can claim or release files directly from **Team Members** or from the new **Team Coordination** section inside the **File Info** inspector.
- Automatic overlap detection flags potential merge conflicts before code or assets diverge:
  - **Medium Risk:** Multiple active agents claiming or targeting the same source script (e.g., `.cs`, `.cpp`, `.h`).
  - **High Risk:** Overlapping claims on lock-sensitive engine assets (`.unity`, `.prefab`, `.asset`, `.mat`, `.uasset`, `.umap`).
- Active conflict counts appear directly on the **Team** tab in the top bar and inside the **Synchronization** tab.

### 4. Shared Project Intelligence (Knowledge Base)
- Publish, search, filter, pin, and manage team architecture decisions, gameplay rules, engine conventions, agent findings, and known issues.
- Link entries directly to project files so teammates can jump straight into the Monaco code editor with one click.
- **Automatic Gemini CLI Context Injection:** Pinned and relevant shared knowledge entries—along with active teammate file claims—are automatically injected into each teammate's local Gemini CLI context preamble so independent agents stay aligned on studio rules.

### 5. Centralized Project Hosting & Synchronization
- Configure a centralized Git repository (`origin`), default integration branch, Team Sync Hub endpoint, auto-sync streaming, and scene/prefab lock warnings.
- Run **Sync Workspace Now**, **Publish Agent Context**, or **Scan Overlaps** on demand and review every sync in the **Synchronization History** table.
- Real-time Server-Sent Events (`/api/team/stream`) keep connected browser sessions synchronized automatically.

### 6. Backward-Compatible Database Migration (`002`)
- Added SQLite Migration `002_team_collaboration.sql` with 5 new additive tables (`teams`, `team_members`, `shared_knowledge`, `sync_events`, `team_activity_events`).
- Migration `001_initial_schema.sql` and all existing `v1.0.0` user tables remain completely untouched.

---

## How to Install v1.1.0 Over v1.0.0 (Windows 11)

1. Click **Download PC (.zip)** in the workspace top bar to download `GameDev-AI-Workspace-Windows11.zip`.
2. Extract the ZIP to a normal folder on your PC (for example, `C:\Users\<you>\Downloads\GameDev-AI-Workspace`).
3. Double-click **`build-windows-exe.bat`** in the extracted folder. It installs dependencies, builds the app, and opens the `release\` folder containing:
   - `GameDev-AI-Workspace-Setup-1.1.0.exe` (Windows 11 installer — upgrades `v1.0.0` in-place)
   - `GameDev-AI-Workspace-Portable-1.1.0.exe` (standalone portable executable)
4. Run **`GameDev-AI-Workspace-Setup-1.1.0.exe`** directly over your existing `v1.0.0` installation. Because both versions share the same Windows App ID (`com.gamedevai.workspace`), your existing local SQLite database is preserved automatically and upgraded via Migration `002` on first launch.

---

## Preserved v1.0.0 Capabilities

All original `v1.0.0` workflows remain intact and unchanged:
- Local-first Gemini CLI adapter (`READ` / `PROPOSE` / `EXECUTE` approval gates)
- Interactive side-by-side Monaco Diff Viewer & per-file/batch approvals
- Unity project inspection & Unreal Engine preview adapter
- Non-destructive Git checkpoints, branch/commit/revert tools, and pre-change file snapshot rollbacks
