@echo off
setlocal enabledelayedexpansion
title GameDev AI Workspace - Publish v1.2.0 to GitHub

cd /d "%~dp0"

echo ============================================================
echo   GameDev AI Workspace - Upload v1.2.0 to GitHub
echo ============================================================
echo.

where git >nul 2>nul
if !errorlevel! neq 0 goto :no_git

if not exist "package.json" goto :no_project

echo Step 1: Create an empty repository on https://github.com/new
echo         (Name it e.g. GameDev-AI-Workspace, do NOT add README/license)
echo.
set /p "REPO_URL=Paste your GitHub repo URL (e.g. https://github.com/you/GameDev-AI-Workspace.git): "
if not defined REPO_URL goto :no_url

if not exist ".git" git init -b main
git add -A
git commit -m "Release v1.2.0: GameDev AI Workspace with Deterministic Agent Execution Framework" >nul 2>nul

git remote get-url origin >nul 2>nul
if !errorlevel! equ 0 goto :update_remote
git remote add origin "%REPO_URL%"
goto :push_now

:update_remote
git remote set-url origin "%REPO_URL%"

:push_now
echo.
echo [1/2] Pushing main branch to %REPO_URL% ...
git branch -M main
git push -u origin main
if !errorlevel! neq 0 goto :push_failed

echo.
echo [2/2] Tagging and pushing v1.2.0 release ...
git tag -fa v1.2.0 -m "GameDev AI Workspace v1.2.0 (Deterministic Agent Execution Framework)"
git push origin v1.2.0 --force
if !errorlevel! neq 0 goto :push_failed

echo.
echo ============================================================
echo   SUCCESS! Uploaded v1.2.0 to GitHub!
echo   - GitHub Actions will automatically build and publish:
echo     * Releases -> v1.2.0 (.exe Installer, Portable .exe, .zip)
echo     * GitHub Pages -> enable under Settings ^> Pages ^> GitHub Actions
echo ============================================================
pause
exit /b 0

:no_git
echo [ERROR] Git is not installed. Download Git from https://git-scm.com/download/win
pause
exit /b 1

:no_project
echo [ERROR] Please run publish-to-github.bat from the extracted GameDev-AI-Workspace folder.
pause
exit /b 1

:no_url
echo [ERROR] No GitHub repository URL was entered.
pause
exit /b 1

:push_failed
echo.
echo [ERROR] Git push failed. Make sure the repository exists on GitHub and you signed in when prompted.
pause
exit /b 1
