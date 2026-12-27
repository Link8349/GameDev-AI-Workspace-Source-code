<#
.SYNOPSIS
    GameDev AI Workspace — Windows 11 x64 W-04 Portable Data Isolation Verification Kit.

.DESCRIPTION
    Repeatable, non-destructive verification script for Windows 11 x64.
    - Inspects Windows OS version, architecture, Node.js, npm, and dependencies.
    - Runs TypeScript checks and automated W-04 unit/integration/hardening tests (and optionally full npm test).
    - Builds renderer, Electron main/preload, and Portable + NSIS Windows x64 packages using existing package.json scripts.
    - Verifies release artifacts, inspects app.asar contents without adding npm dependencies, and generates SHA-256 hashes.
    - Prepares isolated manual-testing sandbox directories under %TEMP% (NEVER touches real %APPDATA% and NEVER uninstalls apps).
    - Emits timestamped JSON and Markdown verification reports and exits non-zero if any mandatory check fails.

.PARAMETER SkipInstall
    Skip running `npm install` even if node_modules is missing.

.PARAMETER SkipPackaging
    Skip `npm run package:win` (only runs renderer + Electron builds and inspects existing release artifacts if present).

.PARAMETER SkipFullTestSuite
    Run only the targeted W-04 test files instead of the entire `npm test` regression suite.

.PARAMETER SkipPrepareSandbox
    Do not create isolated manual test directories under %TEMP%.

.PARAMETER ReportDir
    Directory where timestamped JSON and Markdown reports are written. Defaults to `<repoRoot>\verification-reports`.

.PARAMETER SandboxRoot
    Isolated temp directory for preparing manual Portable test folders. Defaults to `%TEMP%\GameDev-W04-Sandbox-<timestamp>`.

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File .\scripts\verify-windows-w04.ps1
#>

[CmdletBinding()]
param(
    [switch]$SkipInstall,
    [switch]$SkipPackaging,
    [switch]$SkipFullTestSuite,
    [switch]$SkipPrepareSandbox,
    [string]$ReportDir = "",
    [string]$SandboxRoot = ""
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$ScriptStartUtc = [DateTime]::UtcNow
$Timestamp = Get-Date -Format "yyyyMMdd-HHmmss"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path

if ([string]::IsNullOrWhiteSpace($ReportDir)) {
    $ReportDir = Join-Path $RepoRoot "verification-reports"
}
if ([string]::IsNullOrWhiteSpace($SandboxRoot)) {
    $SandboxRoot = Join-Path ([System.IO.Path]::GetTempPath()) "GameDev-W04-Sandbox-$Timestamp"
}

$Checks = New-Object System.Collections.Generic.List[object]
$Artifacts = New-Object System.Collections.Generic.List[object]
$MandatoryFailures = 0

function Add-CheckResult {
    param(
        [string]$Id,
        [string]$Name,
        [bool]$Mandatory,
        [ValidateSet("PASS", "FAIL", "SKIPPED", "WARN")]
        [string]$Status,
        [string]$Details,
        [int]$DurationMs = 0
    )
    $entry = [ordered]@{
        id         = $Id
        name       = $Name
        mandatory  = $Mandatory
        status     = $Status
        durationMs = $DurationMs
        details    = $Details
    }
    $Checks.Add($entry)
    if ($Mandatory -and $Status -eq "FAIL") {
        $script:MandatoryFailures++
    }
    $color = switch ($Status) {
        "PASS"    { "Green" }
        "FAIL"    { "Red" }
        "WARN"    { "Yellow" }
        "SKIPPED" { "DarkGray" }
    }
    Write-Host ("[{0}] {1} - {2}: {3}" -f $Status, $Id, $Name, $Details) -ForegroundColor $color
}

function Invoke-LoggedCommand {
    param(
        [string]$Id,
        [string]$Name,
        [bool]$Mandatory,
        [string]$FilePath,
        [string[]]$Arguments,
        [string]$WorkingDirectory = $RepoRoot
    )
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $outputLines = @()
    $exitCode = -1
    try {
        Push-Location $WorkingDirectory
        $prevEap = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        try {
            $outputLines = & $FilePath @Arguments 2>&1 | ForEach-Object { $_.ToString() }
            $exitCode = $LASTEXITCODE
        } finally {
            $ErrorActionPreference = $prevEap
            Pop-Location
        }
    } catch {
        $outputLines += $_.Exception.Message
        $exitCode = 1
    }
    $sw.Stop()

    $tail = ($outputLines | Select-Object -Last 12) -join "`n"
    if ($exitCode -eq 0) {
        Add-CheckResult -Id $Id -Name $Name -Mandatory $Mandatory -Status "PASS" -Details ("exit=0 ({0} lines)" -f $outputLines.Count) -DurationMs ([int]$sw.ElapsedMilliseconds)
    } else {
        Add-CheckResult -Id $Id -Name $Name -Mandatory $Mandatory -Status "FAIL" -Details ("exit={0}. Tail:`n{1}" -f $exitCode, $tail) -DurationMs ([int]$sw.ElapsedMilliseconds)
    }
    return [ordered]@{
        exitCode = $exitCode
        output   = $outputLines
    }
}

Write-Host "=================================================================" -ForegroundColor Cyan
Write-Host " GameDev AI Workspace — Windows 11 x64 W-04 Verification Kit" -ForegroundColor Cyan
Write-Host " Repository: $RepoRoot" -ForegroundColor Cyan
Write-Host " Timestamp : $Timestamp" -ForegroundColor Cyan
Write-Host "=================================================================" -ForegroundColor Cyan

# -------------------------------------------------------------------------
# 1. Windows OS, Architecture, Node.js, npm & Read-Only AppData Inspection
# -------------------------------------------------------------------------
$osInfo = Get-CimInstance -ClassName Win32_OperatingSystem
$is64BitOs = [Environment]::Is64BitOperatingSystem
$procArch = $env:PROCESSOR_ARCHITECTURE
$osSummary = "$($osInfo.Caption) (Version $($osInfo.Version), Build $($osInfo.BuildNumber), Arch=$procArch, 64Bit=$is64BitOs)"

if ($is64BitOs -and [int]$osInfo.BuildNumber -ge 22000) {
    Add-CheckResult -Id "ENV-01" -Name "Windows 11 x64 OS Check" -Mandatory $true -Status "PASS" -Details $osSummary
} elseif ($is64BitOs) {
    Add-CheckResult -Id "ENV-01" -Name "Windows 11 x64 OS Check" -Mandatory $true -Status "WARN" -Details "Non-Windows-11 64-bit Windows detected: $osSummary"
} else {
    Add-CheckResult -Id "ENV-01" -Name "Windows 11 x64 OS Check" -Mandatory $true -Status "FAIL" -Details "64-bit Windows x64 is required: $osSummary"
}

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
    Add-CheckResult -Id "ENV-02" -Name "Node.js >= 22.14.0 (node:sqlite)" -Mandatory $true -Status "FAIL" -Details "node.exe not found in PATH."
} else {
    $nodeVersionRaw = (& node -v).Trim()
    $nodeVer = [Version]($nodeVersionRaw.TrimStart('v'))
    $minNode = [Version]"22.14.0"
    if ($nodeVer -ge $minNode) {
        Add-CheckResult -Id "ENV-02" -Name "Node.js >= 22.14.0 (node:sqlite)" -Mandatory $true -Status "PASS" -Details "Found Node $nodeVersionRaw at $($nodeCmd.Source)"
    } else {
        Add-CheckResult -Id "ENV-02" -Name "Node.js >= 22.14.0 (node:sqlite)" -Mandatory $true -Status "FAIL" -Details "Found Node $nodeVersionRaw, but >= v22.14.0 is required for built-in node:sqlite."
    }
}

$npmCmd = Get-Command npm.cmd -ErrorAction SilentlyContinue
if (-not $npmCmd) { $npmCmd = Get-Command npm -ErrorAction SilentlyContinue }
if (-not $npmCmd) {
    Add-CheckResult -Id "ENV-03" -Name "npm CLI Check" -Mandatory $true -Status "FAIL" -Details "npm not found in PATH."
} else {
    $npmVer = (& $npmCmd.Source -v).Trim()
    Add-CheckResult -Id "ENV-03" -Name "npm CLI Check" -Mandatory $true -Status "PASS" -Details "Found npm $npmVer at $($npmCmd.Source)"
}

# Read-only inspection of real %APPDATA% (NEVER modifies or deletes anything)
$RealAppDataProductDir = Join-Path $env:APPDATA "GameDev AI Workspace"
$RealAppDataDbPath = Join-Path $RealAppDataProductDir "gamedev-team-hub.sqlite"
$RealAppDataSnapshotBefore = [ordered]@{
    directoryExists = Test-Path -LiteralPath $RealAppDataProductDir
    databaseExists  = Test-Path -LiteralPath $RealAppDataDbPath
    databaseSha256  = if (Test-Path -LiteralPath $RealAppDataDbPath) { (Get-FileHash -Algorithm SHA256 -LiteralPath $RealAppDataDbPath).Hash.ToLowerInvariant() } else { $null }
}
Add-CheckResult -Id "ENV-04" -Name "Read-Only %APPDATA% Baseline Snapshot" -Mandatory $false -Status "PASS" -Details ("Real AppData dirExists={0}, dbExists={1} (script will NEVER modify real %APPDATA%)" -f $RealAppDataSnapshotBefore.directoryExists, $RealAppDataSnapshotBefore.databaseExists)

# -------------------------------------------------------------------------
# 2. Dependencies Check
# -------------------------------------------------------------------------
$NodeModulesPath = Join-Path $RepoRoot "node_modules"
if (Test-Path -LiteralPath $NodeModulesPath) {
    Add-CheckResult -Id "DEP-01" -Name "node_modules Present" -Mandatory $true -Status "PASS" -Details "Using existing node_modules at $NodeModulesPath"
} elseif ($SkipInstall) {
    Add-CheckResult -Id "DEP-01" -Name "node_modules Present" -Mandatory $true -Status "FAIL" -Details "node_modules missing and -SkipInstall was specified."
} else {
    $null = Invoke-LoggedCommand -Id "DEP-01" -Name "Install Dependencies (npm install)" -Mandatory $true -FilePath $npmCmd.Source -Arguments @("install")
}

# -------------------------------------------------------------------------
# 3. TypeScript & Automated W-04 + Regression Tests
# -------------------------------------------------------------------------
$npxCmd = Get-Command npx.cmd -ErrorAction SilentlyContinue
if (-not $npxCmd) { $npxCmd = Get-Command npx -ErrorAction SilentlyContinue }

if ($npxCmd -and $npmCmd -and (Test-Path -LiteralPath $NodeModulesPath)) {
    $null = Invoke-LoggedCommand -Id "TSC-01" -Name "TypeScript Check (Renderer/Shared/Backend)" -Mandatory $true -FilePath $npxCmd.Source -Arguments @("tsc", "--noEmit")
    $null = Invoke-LoggedCommand -Id "TSC-02" -Name "TypeScript Check (Electron)" -Mandatory $true -FilePath $npxCmd.Source -Arguments @("tsc", "-p", "tsconfig.electron.json", "--noEmit")
    $null = Invoke-LoggedCommand -Id "TEST-W04" -Name "Automated W-04A / W-04B / W-04C Isolation & Hardening Tests" -Mandatory $true -FilePath $npxCmd.Source -Arguments @(
        "tsx", "--test",
        "tests/w04PortableDataIsolation.test.ts",
        "tests/w04bElectronIntegration.test.ts",
        "tests/w04cLegacyDataMigration.test.ts"
    )

    if ($SkipFullTestSuite) {
        Add-CheckResult -Id "TEST-ALL" -Name "Full Regression Suite (npm test)" -Mandatory $false -Status "SKIPPED" -Details "Skipped via -SkipFullTestSuite."
    } else {
        $null = Invoke-LoggedCommand -Id "TEST-ALL" -Name "Full Regression Suite (npm test)" -Mandatory $true -FilePath $npmCmd.Source -Arguments @("test")
    }
}

# -------------------------------------------------------------------------
# 4. Build Renderer, Electron, and Windows Portable + NSIS Packages
# -------------------------------------------------------------------------
if ($npmCmd -and (Test-Path -LiteralPath $NodeModulesPath)) {
    if ($SkipPackaging) {
        $null = Invoke-LoggedCommand -Id "BUILD-01" -Name "Build Renderer & Zip (npm run build)" -Mandatory $true -FilePath $npmCmd.Source -Arguments @("run", "build")
        $null = Invoke-LoggedCommand -Id "BUILD-02" -Name "Build Electron Bundles (npm run build:electron)" -Mandatory $true -FilePath $npmCmd.Source -Arguments @("run", "build:electron")
        Add-CheckResult -Id "BUILD-03" -Name "Build Windows Portable + NSIS (.exe)" -Mandatory $false -Status "SKIPPED" -Details "Skipped via -SkipPackaging."
    } else {
        $null = Invoke-LoggedCommand -Id "BUILD-WIN" -Name "Build Renderer + Electron + Portable & NSIS (.exe) via npm run package:win" -Mandatory $true -FilePath $npmCmd.Source -Arguments @("run", "package:win")
    }
}

# -------------------------------------------------------------------------
# 5. Packaged Artifacts, SHA-256 Hashes, and Zero-Dependency app.asar Audit
# -------------------------------------------------------------------------
$ReleaseDir = Join-Path $RepoRoot "release"
$PortableExe = Get-ChildItem -Path $ReleaseDir -Filter "GameDev-AI-Workspace-Portable-*.exe" -ErrorAction SilentlyContinue | Select-Object -First 1
$NsisExe = Get-ChildItem -Path $ReleaseDir -Filter "GameDev-AI-Workspace-Setup-*.exe" -ErrorAction SilentlyContinue | Select-Object -First 1
$UnpackedExe = Join-Path $ReleaseDir "win-unpacked\GameDev AI Workspace.exe"
$AsarPath = Join-Path $ReleaseDir "win-unpacked\resources\app.asar"

function Record-ArtifactHash {
    param([string]$Label, [string]$PathToFile, [bool]$Mandatory)
    if ($PathToFile -and (Test-Path -LiteralPath $PathToFile)) {
        $fi = Get-Item -LiteralPath $PathToFile
        $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $PathToFile).Hash.ToLowerInvariant()
        $Artifacts.Add([ordered]@{
            label  = $Label
            path   = $fi.FullName
            bytes  = $fi.Length
            sha256 = $hash
        })
        Add-CheckResult -Id ("ART-" + $Artifacts.Count) -Name ("Artifact Present & Hashed: " + $Label) -Mandatory $Mandatory -Status "PASS" -Details ("{0} bytes | SHA-256={1}" -f $fi.Length, $hash)
    } else {
        $status = if ($Mandatory) { "FAIL" } else { "SKIPPED" }
        Add-CheckResult -Id ("ART-MISS-" + $Label) -Name ("Artifact Missing: " + $Label) -Mandatory $Mandatory -Status $status -Details "Expected artifact not found in release\."
    }
}

$packagingRequired = -not $SkipPackaging
Record-ArtifactHash -Label "Portable-EXE" -PathToFile ($(if ($PortableExe) { $PortableExe.FullName } else { "" })) -Mandatory $packagingRequired
Record-ArtifactHash -Label "NSIS-Setup-EXE" -PathToFile ($(if ($NsisExe) { $NsisExe.FullName } else { "" })) -Mandatory $packagingRequired
Record-ArtifactHash -Label "Unpacked-EXE" -PathToFile $UnpackedExe -Mandatory $packagingRequired
Record-ArtifactHash -Label "Unpacked-app.asar" -PathToFile $AsarPath -Mandatory $packagingRequired

$AsarAuditSummary = $null
if (Test-Path -LiteralPath $AsarPath) {
    $asarScript = @'
const fs = require("fs");
const asarPath = process.argv[1];
const fd = fs.openSync(asarPath, "r");
const sizeBuf = Buffer.alloc(16);
fs.readSync(fd, sizeBuf, 0, 16, 0);
const headerSize = sizeBuf.readUInt32LE(4);
const headerStringLen = sizeBuf.readUInt32LE(12);
const headerBuf = Buffer.alloc(headerStringLen);
fs.readSync(fd, headerBuf, 0, headerStringLen, 16);
const header = JSON.parse(headerBuf.toString("utf8"));
const payloadStart = 8 + headerSize;
const entries = [];
function flatten(node, prefix = "") {
  if (!node || !node.files) return;
  for (const [name, child] of Object.entries(node.files)) {
    const rel = prefix ? `${prefix}/${name}` : name;
    if (child.files) flatten(child, rel);
    else entries.push({ path: rel, size: child.size || 0, offset: child.offset ? Number(child.offset) : null });
  }
}
flatten(header);
const all = entries.map(e => e.path);
const mainEntry = entries.find(e => e.path === "dist-electron/main/index.cjs");
let hardeningOk = false;
if (mainEntry && mainEntry.offset !== null) {
  const buf = Buffer.alloc(mainEntry.size);
  fs.readSync(fd, buf, 0, mainEntry.size, payloadStart + mainEntry.offset);
  const txt = buf.toString("utf8");
  hardeningOk = txt.includes("DATABASE_PROMOTED_RECEIPT_PENDING") && txt.includes("verifyRecoveryArchive") && txt.includes("finalizePromotedDatabaseReceipt");
}
fs.closeSync(fd);
const requiredLazy = ["AnimationStudioWorkspace-","ArtDirectionWorkspace-","ExecutionWorkspace-","TeamWorkspace-","TokenBenchmarkWorkspace-","HelpDocumentationWorkspace-"];
const missingLazy = requiredLazy.filter(p => !all.some(f => f.startsWith("dist/assets/" + p) && f.endsWith(".js")));
const migrations = all.filter(f => f.startsWith("dist-electron/migrations/") && f.endsWith(".sql"));
const maps = all.filter(f => f.endsWith(".map"));
const pdfs = all.filter(f => f.toLowerCase().endsWith(".pdf"));
const dbs = all.filter(f => f.endsWith(".sqlite") || f.endsWith(".sqlite-wal") || f.endsWith(".sqlite-shm"));
const ok =
  all.includes("dist-electron/main/index.cjs") &&
  all.includes("dist-electron/preload/index.cjs") &&
  all.includes("dist/index.html") &&
  all.some(f => /^dist\/assets\/browserPreviewAdapter-.*\.js$/.test(f)) &&
  all.some(f => /^dist\/assets\/editor\.worker-.*\.js$/.test(f)) &&
  all.some(f => /^dist\/assets\/codicon-.*\.ttf$/.test(f)) &&
  missingLazy.length === 0 &&
  migrations.length === 12 &&
  maps.length === 0 &&
  pdfs.length === 0 &&
  dbs.length === 0 &&
  hardeningOk;
console.log(JSON.stringify({ ok, totalFiles: all.length, migrationsCount: migrations.length, missingLazy, mapsCount: maps.length, pdfsCount: pdfs.length, dbsCount: dbs.length, hardeningOk }));
process.exit(ok ? 0 : 1);
'@
    $asarResult = Invoke-LoggedCommand -Id "ASAR-01" -Name "Inspect app.asar Packaging & Hygiene (Zero New Deps)" -Mandatory $true -FilePath $nodeCmd.Source -Arguments @("-e", $asarScript, $AsarPath)
    $AsarAuditSummary = ($asarResult.output | Select-Object -Last 1)
}

# -------------------------------------------------------------------------
# 6. Prepare Isolated Non-Destructive Manual Test Sandbox under %TEMP%
# -------------------------------------------------------------------------
$SandboxPrepared = $false
if ($SkipPrepareSandbox) {
    Add-CheckResult -Id "SBOX-01" -Name "Prepare Isolated Manual Verification Sandbox" -Mandatory $false -Status "SKIPPED" -Details "Skipped via -SkipPrepareSandbox."
} elseif ($PortableExe -and (Test-Path -LiteralPath $PortableExe.FullName)) {
    try {
        $dirs = @(
            "01-Portable-Normal",
            "02-Portable Spaces & Café 日本語",
            "03-Portable-Copy-A",
            "04-Portable-Copy-B",
            "05-Portable-ReadOnly-ACL"
        )
        New-Item -ItemType Directory -Path $SandboxRoot -Force | Out-Null
        foreach ($d in $dirs) {
            $targetDir = Join-Path $SandboxRoot $d
            New-Item -ItemType Directory -Path $targetDir -Force | Out-Null
            Copy-Item -LiteralPath $PortableExe.FullName -Destination (Join-Path $targetDir $PortableExe.Name) -Force
        }
        $readmePath = Join-Path $SandboxRoot "READ_ME_MANUAL_TESTS.txt"
        $readmeContent = @"
GameDev AI Workspace — Isolated W-04 Manual Windows 11 Verification Sandbox
Created: $Timestamp
Location: $SandboxRoot

Follow docs\WINDOWS_W04_VERIFICATION_KIT.md for exact step-by-step checks:
  1. 01-Portable-Normal              -> Launch normally; verify .\data\ created, %APPDATA% untouched.
  2. 02-Portable Spaces & Café 日本語 -> Launch from path with spaces & Unicode.
  3. 03-Portable-Copy-A & 04-Copy-B  -> Run both simultaneously; verify independent data\ and single-instance locks.
  4. 05-Portable-ReadOnly-ACL        -> Apply deny-write ACL ONLY to this temp folder (see guide) and confirm fail-closed dialog.

SAFE CLEANUP WHEN DONE:
  Reset ACLs if applied, then delete ONLY this temp folder:
    icacls "$SandboxRoot\05-Portable-ReadOnly-ACL" /reset /T
    Remove-Item -LiteralPath "$SandboxRoot" -Recurse -Force
"@
        Set-Content -LiteralPath $readmePath -Value $readmeContent -Encoding UTF8
        $SandboxPrepared = $true
        Add-CheckResult -Id "SBOX-01" -Name "Prepare Isolated Manual Verification Sandbox" -Mandatory $false -Status "PASS" -Details "Prepared 5 isolated Portable test folders under $SandboxRoot"
    } catch {
        Add-CheckResult -Id "SBOX-01" -Name "Prepare Isolated Manual Verification Sandbox" -Mandatory $false -Status "WARN" -Details $_.Exception.Message
    }
} else {
    Add-CheckResult -Id "SBOX-01" -Name "Prepare Isolated Manual Verification Sandbox" -Mandatory $false -Status "SKIPPED" -Details "Portable .exe not built yet (run without -SkipPackaging)."
}

# Verify real %APPDATA% remained untouched by the script
$RealAppDataSnapshotAfter = [ordered]@{
    directoryExists = Test-Path -LiteralPath $RealAppDataProductDir
    databaseExists  = Test-Path -LiteralPath $RealAppDataDbPath
    databaseSha256  = if (Test-Path -LiteralPath $RealAppDataDbPath) { (Get-FileHash -Algorithm SHA256 -LiteralPath $RealAppDataDbPath).Hash.ToLowerInvariant() } else { $null }
}
if ($RealAppDataSnapshotBefore.databaseSha256 -eq $RealAppDataSnapshotAfter.databaseSha256 -and $RealAppDataSnapshotBefore.directoryExists -eq $RealAppDataSnapshotAfter.directoryExists) {
    Add-CheckResult -Id "SAFE-01" -Name "Real %APPDATA% Non-Destructive Verification" -Mandatory $true -Status "PASS" -Details "Real %APPDATA%\GameDev AI Workspace remained 100% untouched."
} else {
    Add-CheckResult -Id "SAFE-01" -Name "Real %APPDATA% Non-Destructive Verification" -Mandatory $true -Status "FAIL" -Details "Unexpected change detected in %APPDATA%\GameDev AI Workspace!"
}

# -------------------------------------------------------------------------
# 7. Write Timestamped JSON and Markdown Verification Reports
# -------------------------------------------------------------------------
New-Item -ItemType Directory -Path $ReportDir -Force | Out-Null
$JsonReportPath = Join-Path $ReportDir "w04-windows-verification-$Timestamp.json"
$MdReportPath = Join-Path $ReportDir "w04-windows-verification-$Timestamp.md"

$ReportObject = [ordered]@{
    schemaVersion            = 1
    generatedAtUtc           = [DateTime]::UtcNow.ToString("o")
    startedAtUtc             = $ScriptStartUtc.ToString("o")
    hostOs                   = $osSummary
    powerShellVersion        = $PSVersionTable.PSVersion.ToString()
    repoRoot                 = $RepoRoot
    sandboxRoot              = if ($SandboxPrepared) { $SandboxRoot } else { $null }
    mandatoryFailures        = $MandatoryFailures
    automatedGateStatus      = if ($MandatoryFailures -eq 0) { "AUTOMATED_CHECKS_PASSED_MANUAL_NATIVE_REQUIRED" } else { "AUTOMATED_CHECKS_FAILED" }
    asarAuditSummary         = $AsarAuditSummary
    realAppDataBefore        = $RealAppDataSnapshotBefore
    realAppDataAfter         = $RealAppDataSnapshotAfter
    artifacts                = $Artifacts
    checks                   = $Checks
}

$ReportObject | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $JsonReportPath -Encoding UTF8

$mdLines = New-Object System.Collections.Generic.List[string]
$mdLines.Add("# Windows 11 x64 W-04 Verification Report — $Timestamp")
$mdLines.Add("")
$mdLines.Add("- **Host OS**: $osSummary")
$mdLines.Add("- **PowerShell**: $($PSVersionTable.PSVersion)")
$mdLines.Add("- **Automated Gate Status**: ``$($ReportObject.automatedGateStatus)``")
$mdLines.Add("- **Mandatory Failures**: $MandatoryFailures")
if ($SandboxPrepared) {
    $mdLines.Add("- **Prepared Manual Sandbox**: ``$SandboxRoot``")
}
$mdLines.Add("")
$mdLines.Add("## Automated Verification Checks")
$mdLines.Add("")
$mdLines.Add("| ID | Check | Mandatory | Status | Duration (ms) | Details |")
$mdLines.Add("|---|---|---:|---|---:|---|")
foreach ($c in $Checks) {
    $safeDetails = ($c.details -replace "`r?`n", " <br> ") -replace "\|", "\|"
    $mdLines.Add("| $($c.id) | $($c.name) | $($c.mandatory) | **$($c.status)** | $($c.durationMs) | $safeDetails |")
}
$mdLines.Add("")
$mdLines.Add("## Release Artifacts & SHA-256 Checksums")
$mdLines.Add("")
if ($Artifacts.Count -eq 0) {
    $mdLines.Add("_No release artifacts were present during this run._")
} else {
    $mdLines.Add("| Artifact | Bytes | SHA-256 | Path |")
    $mdLines.Add("|---|---:|---|---|")
    foreach ($a in $Artifacts) {
        $mdLines.Add("| $($a.label) | $($a.bytes) | ``$($a.sha256)`` | ``$($a.path)`` |")
    }
}
$mdLines.Add("")
$mdLines.Add("## Required Manual Native Windows 11 Checks (See docs/WINDOWS_W04_VERIFICATION_KIT.md)")
$mdLines.Add("")
$mdLines.Add("- [ ] Portable launch in normal folder (``01-Portable-Normal``) creates ``.\data\`` and leaves ``%APPDATA%`` untouched")
$mdLines.Add("- [ ] Portable launch in folder with spaces & Unicode (``02-Portable Spaces & Café 日本語``)")
$mdLines.Add("- [ ] Two independent Portable installs (``03-Portable-Copy-A`` & ``04-Portable-Copy-B``) run concurrently with isolated ``data\`` & locks")
$mdLines.Add("- [ ] Portable + NSIS installed app side-by-side maintain completely independent workspaces")
$mdLines.Add("- [ ] Data persistence across clean shutdown & relaunch (WAL flushed cleanly)")
$mdLines.Add("- [ ] Fixture-based Legacy AppData migration (Option A Fresh, Option B Copy + legacy preserved, recovery flow)")
$mdLines.Add("- [ ] UNC network share rejection (fail-closed dialog, exit 1, zero AppData fallback)")
$mdLines.Add("- [ ] NTFS read-only ACL rejection (fail-closed dialog, exit 1, zero AppData fallback)")
$mdLines.Add("- [ ] Mapped network drive caveat acknowledged")
$mdLines.Add("")
$mdLines | Set-Content -LiteralPath $MdReportPath -Encoding UTF8

Write-Host ""
Write-Host "Reports written:" -ForegroundColor Cyan
Write-Host "  JSON    : $JsonReportPath" -ForegroundColor Cyan
Write-Host "  Markdown: $MdReportPath" -ForegroundColor Cyan

if ($MandatoryFailures -gt 0) {
    Write-Host ("FAILED: {0} mandatory verification check(s) failed." -f $MandatoryFailures) -ForegroundColor Red
    exit 1
}

Write-Host "AUTOMATED CHECKS PASSED. Complete manual native Windows 11 checks in docs\WINDOWS_W04_VERIFICATION_KIT.md before marking W-04 COMPLETE." -ForegroundColor Green
exit 0
