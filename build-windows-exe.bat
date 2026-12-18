@echo off
setlocal enabledelayedexpansion
title GameDev AI Workspace - Windows 11 EXE Builder

cd /d "%~dp0"

echo ============================================================
echo   GameDev AI Workspace - Building Windows 11 (.exe)
echo ============================================================
echo.

if exist "package.json" goto :has_project

echo [SETUP] Detected launch from inside a ZIP archive viewer.
echo [SETUP] Searching Downloads and Desktop for GameDev-AI-Workspace ZIP...
set "ZIP_FOUND="
call :check_zip_dir "%USERPROFILE%\Downloads"
call :check_zip_dir "%USERPROFILE%\Desktop"
call :check_zip_dir "%USERPROFILE%\OneDrive\Downloads"
call :check_zip_dir "%USERPROFILE%\OneDrive\Desktop"

if not defined ZIP_FOUND goto :missing_package_json

set "EXTRACT_DIR=%USERPROFILE%\GameDev-AI-Workspace-App"
echo [SETUP] Found archive: %ZIP_FOUND%
echo [SETUP] Extracting all files to: %EXTRACT_DIR%
powershell -NoProfile -ExecutionPolicy Bypass -Command "Expand-Archive -LiteralPath $env:ZIP_FOUND -DestinationPath $env:EXTRACT_DIR -Force"
if !errorlevel! neq 0 goto :missing_package_json

if exist "%EXTRACT_DIR%\GameDev-AI-Workspace\package.json" cd /d "%EXTRACT_DIR%\GameDev-AI-Workspace"
if exist "%EXTRACT_DIR%\package.json" cd /d "%EXTRACT_DIR%"
if exist "package.json" goto :has_project

:missing_package_json
echo.
echo [ERROR] Could not find package.json in: %CD%
echo.
echo Please right-click GameDev-AI-Workspace-Windows11.zip, click
echo "Extract All...", open the extracted GameDev-AI-Workspace folder,
echo and double-click build-windows-exe.bat from there.
echo.
pause
exit /b 1

:has_project
echo [OK] Project folder: %CD%
echo.

where node >nul 2>nul
if !errorlevel! neq 0 goto :no_node

where npm >nul 2>nul
if !errorlevel! neq 0 goto :no_npm

where git >nul 2>nul
if !errorlevel! neq 0 goto :install_git
for /f "delims=" %%V in ('git --version') do echo [OK] Detected %%V
goto :step_install

:install_git
echo [SETUP] Git was not found. Installing Git for Windows via winget...
winget install --id Git.Git -e --source winget --accept-package-agreements --accept-source-agreements
if !errorlevel! neq 0 goto :git_warn
set "PATH=%PATH%;C:\Program Files\Git\cmd"
echo [OK] Git for Windows installed.
goto :step_install

:git_warn
echo [WARN] Automatic Git install did not complete. You can install Git from https://git-scm.com/download/win

:step_install
echo.
echo [1/4] Installing dependencies (network-resilient mode)...
set "npm_config_maxsockets=4"
set "npm_config_fetch_retries=5"
set "npm_config_fetch_retry_mintimeout=5000"
set "npm_config_fetch_retry_maxtimeout=60000"
set "INSTALL_TRY=0"

:retry_install
set /a INSTALL_TRY+=1
echo [1/4] Attempt !INSTALL_TRY! of 3...
call npm install --no-audit --no-fund --prefer-offline --maxsockets=4 --fetch-retries=5 --fetch-retry-mintimeout=5000 --fetch-retry-maxtimeout=60000
set "INSTALL_RC=!errorlevel!"
if !INSTALL_RC! equ 0 if exist "node_modules\vite\package.json" if exist "node_modules\@tailwindcss\vite\package.json" if exist "node_modules\electron-builder\package.json" goto :install_ok

echo.
echo [WARN] npm install attempt !INSTALL_TRY! failed ^(exit code !INSTALL_RC!^).
if !INSTALL_TRY! geq 3 goto :fail_npm_install
echo [WARN] Waiting 4 seconds for network / Windows Defender before retrying...
timeout /t 4 /nobreak >nul
goto :retry_install

:install_ok
echo [OK] All dependencies installed.

echo.
echo [2/4] Building web UI bundle...
call ".\node_modules\.bin\vite.cmd" build
if !errorlevel! neq 0 goto :fail_vite_build

echo.
echo [3/4] Building Electron main and preload processes...
call npm run build:electron
if !errorlevel! neq 0 goto :fail_electron_build

echo.
echo [4/4] Packaging Windows 11 Portable and Installer .exe...
set "CSC_IDENTITY_AUTO_DISCOVERY=false"
call ".\node_modules\.bin\electron-builder.cmd" --config electron/electron-builder.json --win --x64
if !errorlevel! equ 0 goto :success

echo.
echo [WARN] Retrying Windows .exe packaging with symlink-safe mode...
call ".\node_modules\.bin\electron-builder.cmd" --config electron/electron-builder.json --win --x64 -c.win.signAndEditExecutable=false
if !errorlevel! neq 0 goto :fail_package

:success
echo.
echo ============================================================
echo   SUCCESS! Your Windows 11 .exe files are ready in:
echo   %CD%\release
echo   - GameDev-AI-Workspace-Portable-1.2.0.exe (run directly)
echo   - GameDev-AI-Workspace-Setup-1.2.0.exe    (installer / upgrades v1.0.0 & v1.1.0)
echo ============================================================
start "" explorer.exe "%CD%\release"
pause
exit /b 0

:check_zip_dir
if defined ZIP_FOUND exit /b 0
if not exist "%~1\GameDev-AI-Workspace*.zip" exit /b 0
for /f "delims=" %%F in ('dir /b /a-d /o-d "%~1\GameDev-AI-Workspace*.zip" 2^>nul') do if not defined ZIP_FOUND set "ZIP_FOUND=%~1\%%F"
exit /b 0

:no_node
echo [ERROR] Node.js 22+ is required. Download it from https://nodejs.org/
pause
exit /b 1

:no_npm
echo [ERROR] npm was not found in PATH. Reinstall Node.js 22+ from https://nodejs.org/
pause
exit /b 1

:fail_npm_install
echo.
echo [ERROR] npm install failed after 3 attempts ^(network reset ECONNRESET or locked folder^).
echo Check your internet connection / VPN / antivirus, then run build-windows-exe.bat again.
echo Already-downloaded packages stay cached so the next run is faster.
pause
exit /b 1

:fail_vite_build
echo [ERROR] Frontend Vite build failed. Check the error output above.
pause
exit /b 1

:fail_electron_build
echo [ERROR] Electron main/preload build failed. Check the error output above.
pause
exit /b 1

:fail_package
echo [ERROR] Windows .exe packaging failed. Check the error output above.
pause
exit /b 1
