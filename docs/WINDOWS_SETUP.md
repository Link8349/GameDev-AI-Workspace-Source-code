# Windows 11 Setup & Building Your `.exe`

Because this AI Studio workspace runs inside a cloud Linux sandbox without Windows/Wine signing tools, the `.exe` binary is built directly on Windows 11 (or automatically via GitHub Actions). Everything required (`electron`, `electron-builder`, bundled `.cjs` main/preload processes, relative Vite asset paths, and the Windows `.ico` icon) is already configured.

## Option 1 — One-Click Build on Your Windows 11 PC (Recommended)

### Prerequisites
1. **Node.js 22 LTS** (`node -v` >= `22.14.0` for built-in `node:sqlite`)
2. **Git for Windows** in `PATH` (`git --version`)
3. **Gemini CLI** installed and authenticated (`gemini --version`)

### Steps
1. Download / export this project folder to your Windows 11 PC and extract the zip.
2. Double-click **`build-windows-exe.bat`** in the project root folder.
3. When it finishes, Windows Explorer automatically opens the **`release\`** folder containing:
   - **`GameDev-AI-Workspace-Portable-1.2.0.exe`** — Standalone portable app (double-click to run directly with zero installation).
   - **`GameDev-AI-Workspace-Setup-1.2.0.exe`** — Standard Windows 11 NSIS installer with Desktop & Start Menu shortcuts.

### Upgrading from v1.0.0 or v1.1.0
Run **`GameDev-AI-Workspace-Setup-1.2.0.exe`** directly on a PC with v1.0.0 or v1.1.0 installed. It uses the same Windows `appId` (`com.gamedevai.workspace`) and automatically applies additive SQLite migrations (`001`–`012`) on first launch while preserving all existing projects, conversations, snapshots, team records, and Git history.

## Data Storage Isolation (Portable vs. NSIS vs. Development)

GameDev AI Workspace isolates persistent application data by distribution mode so Portable and installed builds never unintentionally share databases or session caches:

| Distribution Mode | Persistent Data Root | Notes |
|---|---|---|
| **Packaged Portable (`.exe`)** | `<PORTABLE_EXECUTABLE_DIR>\data` | Self-contained alongside the Portable `.exe` (`gamedev-team-hub.sqlite`, `session-data\`, `animation-artifacts\`, `virtual-unity-projects\`, `backups\`). |
| **Packaged NSIS Installer** | `%APPDATA%\GameDev AI Workspace` | Standard Windows per-user application data directory. |
| **Unpackaged Electron Dev** | `%APPDATA%\gamedev-ai-workspace-dev` | Isolated from production NSIS and Portable data. |
| **Browser Preview (`npm run dev`)** | `<repo>\.data\` | Local web-server preview storage only. |

### Portable First-Launch Migration & Safety Rules
- **Non-destructive legacy migration:** On first launch of a fresh Portable installation, if an existing legacy `%APPDATA%\GameDev AI Workspace\gamedev-team-hub.sqlite` database is detected, a native dialog lets you choose **Start Fresh** or **Copy Existing Legacy Data into Portable**. Legacy AppData is never deleted or modified.
- **Fail-closed storage checks:** Portable mode refuses to launch from UNC network shares (`\\server\share`) or read-only directories and never silently falls back to `%APPDATA%`. Do not run Portable mode from mapped network drives (`Z:\`) backed by SMB/CIFS shares, as SQLite WAL requires local or removable disk locking.
- **External projects & credentials:** Your Unity/Unreal project folders remain at their original disk locations, and external Gemini/Orca credentials (`~/.gemini`, etc.) are never copied into Portable `data\`.

### Windows 11 Release Verification Kit
Before shipping a Windows 11 x64 build, run the automated non-destructive verification script and complete the manual native Windows 11 checklist documented in **`docs/WINDOWS_W04_VERIFICATION_KIT.md`**:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\verify-windows-w04.ps1
```

## Option 2 — Build from PowerShell

```powershell
npm install
npm run package:win
```

To build only the standalone portable `.exe`:

```powershell
npm run package:win:portable
```

## Option 3 — Automatic Cloud Build via GitHub Actions (No Local Build Needed)

Push this repository to GitHub and open the **Actions** tab -> **Build Windows 11 EXE** -> **Run workflow**. GitHub's Windows runner builds and attaches `GameDev-AI-Workspace-Windows11-EXE` (`Portable` + `Setup` `.exe`) as a downloadable artifact.

## Running in Development Mode on Windows 11

Terminal 1:
```powershell
npm run dev
```

Terminal 2:
```powershell
npm run build:electron
$env:ELECTRON_RENDERER_URL="http://localhost:3000"
npx electron .
```
