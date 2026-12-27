# Windows 11 x64 W-04 Portable Data Isolation — Native Verification Kit

> **Current W-04 Completion Status:** **INCOMPLETE** (automated builds, unit/integration/hardening tests, and unpacked ASAR inspection have passed on Linux, **native Windows 11 x64 execution has NOT yet been run**).
>
> W-04 may only be marked **COMPLETE — WINDOWS VERIFIED** after both the automated PowerShell verification script and all manual native Windows 11 checks below pass on a real Windows 11 x64 machine.

---

## 1. Automated vs. Manual Verification Matrix

| Category | Verification Item | Automated by `verify-windows-w04.ps1` | Manual Native Windows 11 Check Required |
|---|---|---:|---:|
| Environment | Windows 11 x64 build, Node.js `>= 22.14.0`, npm, dependencies | Yes | No |
| Type Safety | `tsc --noEmit` + `tsc -p tsconfig.electron.json --noEmit` | Yes | No |
| Automated Tests | W-04A, W-04B, W-04C (65 tests incl. hardening) + full `npm test` | Yes | No |
| Packaging | `npm run package:win` (Portable `.exe` + NSIS Setup `.exe` + unpacked ASAR) | Yes | No |
| Artifact Hygiene | SHA-256 hashes + `app.asar` check (zero `.map`/`.pdf`/`.sqlite`/tests) | Yes | No |
| Non-Destructive Safety | Confirms real `%APPDATA%\GameDev AI Workspace` untouched by script | Yes | Yes (re-verify after manual tests) |
| Runtime Storage | Portable normal directory creates `<exeDir>\data\` | Prepares folder only | **Yes** |
| Runtime Paths | Portable directory with spaces & Unicode (`02-Portable Spaces & Café 日本語`) | Prepares folder only | **Yes** |
| Multi-Instance Isolation | Two Portable copies run side-by-side with independent `data\` & locks | Prepares folders only | **Yes** |
| Distribution Isolation | Portable + NSIS side-by-side never share DB/settings/session-data | No | **Yes** |
| Durability | Data persists across clean shutdown & restart (SQLite WAL flush) | No | **Yes** |
| Legacy Migration | Fixture-based Option A (Fresh), Option B (Copy), & Recovery flows | Unit-tested in temp | **Yes** |
| Fail-Closed Security | UNC share rejection (`\\host\share`) with native dialog & zero AppData fallback | Unit-tested | **Yes** |
| Fail-Closed Security | NTFS read-only ACL rejection with native dialog & zero AppData fallback | Prepares folder only | **Yes** |
| Network Drive Caveat | Mapped network drive letter (`Z:\`) operational policy | Documented | **Yes (acknowledge)** |

---

## 2. Running the Automated Verification Script (Windows 11 PowerShell)

### Prerequisites
- Windows 11 x64
- Node.js `>= 22.14.0` (LTS 22+) in `PATH`
- Extracted or cloned repository root folder

### Run Full Automated Verification & Packaging
Open **PowerShell** in the project root folder and run:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\verify-windows-w04.ps1
```

### Useful Optional Flags
- Fast re-check without re-packaging `.exe` installers:
  ```powershell
  powershell -ExecutionPolicy Bypass -File .\scripts\verify-windows-w04.ps1 -SkipPackaging
  ```
- Run only W-04 tests (skip full test suite):
  ```powershell
  powershell -ExecutionPolicy Bypass -File .\scripts\verify-windows-w04.ps1 -SkipFullTestSuite
  ```

### Safety Guarantees of the Script
- **NEVER** uninstalls existing applications.
- **NEVER** deletes, renames, or modifies your real `%APPDATA%\GameDev AI Workspace` directory (it records a read-only SHA-256 baseline before and after and fails `SAFE-01` if any change occurred).
- **NEVER** modifies live project folders or `.data/`.
- Exits with a **non-zero exit code (`1`)** if any mandatory automated check fails.
- Writes timestamped JSON + Markdown reports to `verification-reports\w04-windows-verification-<timestamp>.{json,md}` and prepares isolated Portable test folders under `%TEMP%\GameDev-W04-Sandbox-<timestamp>\`.

---

## 3. Manual Native Windows 11 Verification Checklist

Use the isolated folders created by the script under `%TEMP%\GameDev-W04-Sandbox-<timestamp>\`.

### Test M-01 — Portable Launch in a Normal Directory
1. Open `%TEMP%\GameDev-W04-Sandbox-<timestamp>\01-Portable-Normal\`.
2. Double-click `GameDev-AI-Workspace-Portable-1.2.0.exe`.
3. If your PC already has a real `%APPDATA%\GameDev AI Workspace\gamedev-team-hub.sqlite`, the **Legacy Migration Dialog** must appear — click **"Start Fresh (Keep Legacy AppData Untouched)"** to protect your real AppData.
4. **Verify:**
   - `01-Portable-Normal\data\gamedev-team-hub.sqlite` is created.
   - `01-Portable-Normal\data\session-data\` is created.
   - `01-Portable-Normal\data\migration-receipt.json` is created (`"mode": "fresh-start"`).
   - `%APPDATA%\GameDev AI Workspace` has NO new or modified files.
5. Close the app cleanly.

### Test M-02 — Portable Launch in a Path with Spaces and Unicode Characters
1. Open `%TEMP%\GameDev-W04-Sandbox-<timestamp>\02-Portable Spaces & Café 日本語\`.
2. Launch `GameDev-AI-Workspace-Portable-1.2.0.exe`.
3. Select **Start Fresh** if prompted.
4. Change a setting or register a test workspace note, then close the app cleanly.
5. **Verify:**
   - `02-Portable Spaces & Café 日本語\data\gamedev-team-hub.sqlite` exists and is non-empty.
   - No corrupted path characters or fallback folder created in `%APPDATA%`.

### Test M-03 — Two Independent Portable Installations (Concurrent + Single-Instance Lock)
1. Launch `03-Portable-Copy-A\GameDev-AI-Workspace-Portable-1.2.0.exe` (select **Start Fresh** if prompted).
2. While Copy A is still open, double-click `03-Portable-Copy-A\GameDev-AI-Workspace-Portable-1.2.0.exe` a second time.
   - **Verify:** The existing Copy A window focuses; a duplicate Copy A window does NOT open.
3. While Copy A is still open, launch `04-Portable-Copy-B\GameDev-AI-Workspace-Portable-1.2.0.exe`.
   - **Verify:** Copy B opens concurrently as a second independent window with its own `04-Portable-Copy-B\data\` directory.
4. Create a distinct project or setting in Copy A only. Confirm it does NOT appear in Copy B.
5. Close both Copy A and Copy B cleanly.

### Test M-04 — Portable + NSIS Installed Application Side-by-Side
1. Install or launch the NSIS build (`release\GameDev-AI-Workspace-Setup-1.2.0.exe`).
2. Verify NSIS stores its database in `%APPDATA%\GameDev AI Workspace\gamedev-team-hub.sqlite`.
3. Launch `01-Portable-Normal\GameDev-AI-Workspace-Portable-1.2.0.exe` alongside NSIS.
4. **Verify:**
   - Both instances run independently without colliding on single-instance locks or SQLite WAL locks.
   - Changes made in NSIS never leak into `01-Portable-Normal\data\`, and vice versa.

### Test M-05 — Data Persistence Across Clean Shutdown & Restarts
1. Open `01-Portable-Normal\GameDev-AI-Workspace-Portable-1.2.0.exe`.
2. Add a project or change an application setting.
3. Close the application normally via the window close button (triggers `before-quit` safe `PASSIVE` WAL checkpoint and clean `db.close()`).
4. Inspect `01-Portable-Normal\data\` — verify no lingering corrupted lock state and `gamedev-team-hub.sqlite` holds your committed state.
5. Relaunch `01-Portable-Normal\GameDev-AI-Workspace-Portable-1.2.0.exe` and verify your changes persist intact.

### Test M-06 — Fixture-Based Legacy Migration Verification (Non-Destructive)
> **Important:** Do NOT test failure/migration edge cases against your production `%APPDATA%` without backing it up first. To verify Option B (Copy Legacy Data) safely:
1. If you have a real `%APPDATA%\GameDev AI Workspace\gamedev-team-hub.sqlite`, record its SHA-256 first:
   ```powershell
   Get-FileHash -Algorithm SHA256 "$env:APPDATA\GameDev AI Workspace\gamedev-team-hub.sqlite"
   ```
2. Copy `GameDev-AI-Workspace-Portable-1.2.0.exe` into a fresh temp folder `%TEMP%\GameDev-W04-MigrationTest\`.
3. Launch it and select **Option B — Copy Existing Legacy Data into Portable**.
4. **Verify:**
   - All projects/settings from AppData appear in Portable.
   - `%TEMP%\GameDev-W04-MigrationTest\data\migration-receipt.json` shows `"mode": "copied-from-legacy"`, `"status": "completed"`, and `"legacyPreserved": true`.
   - Re-run `Get-FileHash` on `%APPDATA%\GameDev AI Workspace\gamedev-team-hub.sqlite` — the hash MUST be identical (legacy AppData was never modified or deleted).
   - Chromium caches (`Cache`, `GPUCache`, `session-data`) and sensitive credential files (`.env`, `oauth*`, `.gemini`) were NOT copied.
5. Relaunch `%TEMP%\GameDev-W04-MigrationTest\GameDev-AI-Workspace-Portable-1.2.0.exe` — verify it opens immediately without re-showing the migration dialog.

### Test M-07 — UNC Network Share Rejection (Fail Closed)
1. Share a temporary folder or reference a local administrative/custom SMB share path such as `\\localhost\TempShare\GameDev-AI-Workspace-Portable-1.2.0.exe` (or any UNC `\\SERVER\Share\` path).
2. Launch the Portable `.exe` directly from the UNC path.
3. **Verify:**
   - Native error dialog appears: **"Portable Storage Unsupported on Network Share"**.
   - Application exits cleanly without opening a workspace window.
   - No `data\` folder is written to the UNC share and NO fallback occurs to `%APPDATA%`.

### Test M-08 — NTFS Read-Only ACL Rejection (Fail Closed)
1. Apply a read-only deny-write ACL **strictly to the isolated sandbox folder** `05-Portable-ReadOnly-ACL`:
   ```powershell
   $roDir = "$env:TEMP\GameDev-W04-Sandbox-<timestamp>\05-Portable-ReadOnly-ACL"
   icacls $roDir /deny "${env:USERNAME}:(OI)(CI)(W,D,DC)"
   ```
2. Double-click `05-Portable-ReadOnly-ACL\GameDev-AI-Workspace-Portable-1.2.0.exe`.
3. **Verify:**
   - Native error dialog appears: **"Application Data Directory Is Not Writable"**.
   - Application exits without launching the workspace and **NEVER** falls back to `%APPDATA%`.
4. **Immediately restore ACLs** so the sandbox folder can be cleaned up:
   ```powershell
   icacls $roDir /reset /T
   ```

### Test M-09 — Mapped Network Drive Caveat (`Z:\`, etc.)
- Windows mapped network drives (e.g., `Z:\Tools\GameDev`) appear as standard drive-letter paths to user-mode path APIs rather than `\\server\share` UNC strings.
- **Policy & Operational Caveat:** Do **not** run Portable mode from an SMB/CIFS mapped network drive; SQLite WAL mode requires local NTFS/exFAT/FAT32 or local removable USB storage for safe atomic locking and crash recovery.

---

## 4. Inspecting Logs, Checksums & Cleaning Up

### Inspecting Verification Reports
- Open the latest `verification-reports\w04-windows-verification-<timestamp>.md` and `.json`.
- Confirm `"mandatoryFailures": 0`, `"asarAuditSummary"` reports `"ok": true`, and `SAFE-01` passed.
- Retain the SHA-256 hashes of `GameDev-AI-Workspace-Portable-1.2.0.exe`, `GameDev-AI-Workspace-Setup-1.2.0.exe`, and `app.asar` for release traceability.

### Safe Cleanup of Temporary Sandbox Folders
Once all manual checks are complete, remove ONLY the temporary sandbox directory (never `%APPDATA%`):

```powershell
icacls "$env:TEMP\GameDev-W04-Sandbox-<timestamp>\05-Portable-ReadOnly-ACL" /reset /T
Remove-Item -LiteralPath "$env:TEMP\GameDev-W04-Sandbox-<timestamp>" -Recurse -Force
```
