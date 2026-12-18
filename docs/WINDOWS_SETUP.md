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
Run **`GameDev-AI-Workspace-Setup-1.2.0.exe`** (or launch the portable v1.2.0 `.exe`) directly on a PC with v1.0.0 or v1.1.0 installed. It uses the same Windows `appId` (`com.gamedevai.workspace`) and automatically applies additive SQLite Migrations `002` and `003` on first launch while preserving all existing projects, conversations, snapshots, team records, and Git history.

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
