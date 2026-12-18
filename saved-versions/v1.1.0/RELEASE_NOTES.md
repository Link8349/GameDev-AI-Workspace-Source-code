# GameDev AI Workspace v1.1.0 — Multi-Agent Team Collaboration Update

## What's New
- **Team Workspace & Live Activity Visibility:** Monitor active teammates, their independent local Gemini CLI agents, active Git branches, file claims, conflict warnings, and a filterable team-wide activity feed (also accessible in the Bottom Panel's new **Team Feed** tab).
- **Team Members & Independent Agents:** Manage team rosters with role-based permissions (`owner`, `lead`, `developer`, `reviewer`), agent presence states, and per-file soft claims/locks without sharing credentials.
- **Shared Project Knowledge:** Publish, search, filter, and pin architecture decisions, gameplay rules, engine conventions, and agent findings. Pinned entries and teammate file claims are automatically injected into every teammate's Gemini CLI context preamble.
- **Centralized Hosting & Synchronization:** Configure centralized Git origin and Team Sync Hub settings, trigger workspace syncs, run overlap scans for lock-sensitive `.unity` / `.prefab` / `.uasset` assets, and inspect full Sync History.
- **File Info Team Coordination:** View active file claimants, claim/release the open file directly from the right inspector, and jump to linked Shared Knowledge entries.

## Upgrading from v1.0.0
1. Extract `GameDev-AI-Workspace-Windows11.zip` (or `GameDev-AI-Workspace-v1.1.0.zip`) on Windows 11.
2. Double-click `build-windows-exe.bat` to build `release\GameDev-AI-Workspace-Setup-1.1.0.exe` and `release\GameDev-AI-Workspace-Portable-1.1.0.exe`.
3. Run `GameDev-AI-Workspace-Setup-1.1.0.exe` directly over your existing v1.0.0 installation (or run the portable `.exe`). It uses the same Windows `appId` (`com.gamedevai.workspace`) and automatically applies additive SQLite Migration `002` while preserving all existing v1.0.0 projects, conversations, approvals, snapshots, and Git history.
