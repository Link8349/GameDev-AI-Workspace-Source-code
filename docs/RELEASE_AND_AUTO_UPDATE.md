# Windows 11 Release & Auto-Update Guide

This guide explains how to publish Windows 11 desktop releases for **GameDev AI Workspace** so installed copies automatically detect, download (with user approval), and install differential updates via GitHub Releases (`Link8349/GameDev-AI-Workspace-Source-code`).

## 1. How Auto-Updates Work

| Distribution | Auto-Update Support | How Users Update |
| --- | --- | --- |
| **Installed Windows 11 Setup** (`GameDev-AI-Workspace-Setup-<ver>.exe`) | **Supported** (`electron-updater`) | Detects new releases on startup (15s delay), every 4 hours, or manually via **Top Bar → Updates**. User approves Download and Restart/Install. |
| **Windows Portable** (`GameDev-AI-Workspace-Portable-<ver>.exe`) | **Manual Notification Only** | Checks GitHub Releases API and provides a link to download the newest release from GitHub. |
| **Browser Preview / Dev Unpacked** | **Not Applicable** | Always serves the active web/local build; auto-updater stays disabled honestly. |

### Safety & Approval Guarantees
- `autoDownload` and `autoInstallOnAppQuit` are disabled by default — downloads and installs require explicit human approval in the **Desktop Updates** modal.
- Before restarting to install, the app checks for unsaved editor tabs, active Gemini Agent runs, active Execution tasks, running Unity CLI jobs, and active Git merge conflicts.
- By default, a timestamped backup of the SQLite database (plus `-wal` / `-shm`) is saved under Electron `userData/backups/` prior to installation.
- Release URLs are strictly allowlisted to `https://github.com/Link8349/GameDev-AI-Workspace-Source-code/releases*`.

---

## 2. Cutting a New Release (`v*` Tag)

1. Update the version in `package.json` (and `shared/workspaceCapabilities.ts` if releasing a new milestone) using SemVer (e.g. `1.2.1` or `1.3.0`).
2. Add a matching heading in `CHANGELOG.md` (for example `## [1.2.1] - YYYY-MM-DD`) so GitHub release notes are populated automatically.
3. Commit your changes to `main`, create a matching `v`-prefixed Git tag, and push:
   ```bash
   git tag v1.2.1
   git push origin main --follow-tags
   ```
4. GitHub Actions (`.github/workflows/release.yml`) runs on `windows-latest` and automatically:
   - Fails closed if the Git tag does not match `v<package.json version>` (`npm run verify:release-tag`).
   - Runs `npm ci`, `npm test`, `npm run lint`, `npm run build`, and `npm run build:electron`.
   - Builds the NSIS installer (`GameDev-AI-Workspace-Setup-<ver>.exe`), differential blockmap (`.blockmap`), updater manifest (`latest.yml`), and Portable `.exe`.
   - Verifies `latest.yml` version, filename, and SHA-512 digest against the built `.exe`, generates `SHA256SUMS.txt`, and builds `RELEASE_NOTES.md` (`npm run verify:release-artifacts`).
   - Publishes all artifacts atomically to GitHub Releases.

> **Dry-Run Testing:** Trigger **Release Windows 11 Build & Auto-Update Release** manually via **Actions → Run workflow** (`workflow_dispatch`). It builds and validates all artifacts and uploads them as workflow artifacts without publishing a GitHub Release.

---

## 3. Enabling Windows Authenticode Code Signing (Optional — Recommended for Production)

Without a certificate, releases are built as **Unsigned QA Builds** and Windows SmartScreen may show a publisher prompt. To enable automatic Authenticode signing in CI:

1. Obtain a Windows Code Signing certificate (`.pfx` / `.p12`) or EV/cloud signing setup.
2. Base64-encode the `.pfx` file locally (never commit certificates or passwords to Git).
3. In GitHub (`Settings → Secrets and variables → Actions`), add two repository secrets:
   - `WIN_CSC_LINK`: Base64 contents of the `.pfx` certificate.
   - `WIN_CSC_KEY_PASSWORD`: Password for the `.pfx` certificate.
4. On the next `v*` tag push, `.github/workflows/release.yml` automatically detects both secrets, signs the Windows executables, and marks the release notes as **Windows Authenticode signed**.

---

## 4. Rollback Procedure (If a Release Has a Regression)

- **Never delete and reuse an already-published `v*` tag**, because `electron-updater` compares SemVer numerically (`1.2.2 > 1.2.1`).
- **Stop further rollouts immediately:** In GitHub Releases, edit the faulty release and convert it to a **Draft** (or mark it as a prerelease) so `releases/latest` points back to the previous stable version.
- **Ship a forward fix:** Revert or patch the regression on `main`, bump `package.json` to the next patch version (e.g. `1.2.2`), and push tag `v1.2.2`.
- **Local database rollback:** If a user needs to restore their local SQLite database after an update, replace `gamedev-workspace.sqlite` in `%APPDATA%\GameDev AI Workspace\` with the timestamped copy saved under `%APPDATA%\GameDev AI Workspace\backups\`.
