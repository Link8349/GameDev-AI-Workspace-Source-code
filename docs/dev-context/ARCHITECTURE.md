# Architecture Overview (Source-Generated)

## Runtime Modes
- **Electron Desktop (`electron/main/index.ts`)**: Local SQLite (`userData`), local Gemini CLI (`LocalGeminiCliAdapter`), direct disk I/O via `ProjectFileService`, strict IPC preload bridge (`window.gamedevBridge`).
- **Browser Preview / Dev Server (`server.ts`)**: Express API + Vite SPA on port 3000, persistent SQLite in `.data/gamedev-team-hub.sqlite`, SSE real-time updates, `BrowserPreviewWorkspaceAdapter`.

## Backend Subsystems (`backend/`)
- **backend/agent**: 2 files, 599 lines (contextSelector.ts, geminiAdapter.ts)
- **backend/animation**: 8 files, 9614 lines (animationStudioService.ts, assetProcessingPipeline.ts, character3dEngine.ts, cloudProviderLayer.ts, pngCodec.ts, skeletal2dEngine.ts, unityAssetImporter.ts, visualConsistencyValidator.ts)
- **backend/art**: 2 files, 1708 lines (artDirectionCompiler.ts, artDirectionService.ts)
- **backend/database**: 1 files, 3288 lines (sqliteDatabase.ts)
- **backend/execution**: 6 files, 5142 lines (executionController.ts, nativeGeminiProvider.ts, orcaCliProvider.ts, providerInterface.ts, stateFingerprint.ts, stateMachine.ts)
- **backend/filesystem**: 2 files, 450 lines (fileService.ts, pathBoundary.ts)
- **backend/git**: 1 files, 612 lines (gitService.ts)
- **backend/history**: 1 files, 201 lines (recoveryService.ts)
- **backend/permissions**: 1 files, 237 lines (permissionManager.ts)
- **backend/projects**: 1 files, 98 lines (projectService.ts)
- **backend/team**: 2 files, 957 lines (conflictAnalyzer.ts, teamService.ts)
- **backend/tokens**: 7 files, 4290 lines (benchmarkEngine.ts, contextEngineering.ts, memoryOptimization.ts, orchestrationOptimizer.ts, pricingAndTelemetry.ts, tokenEfficiencyService.ts, tokenRepository.ts)

## Build & Verification Commands
- Dev server: `tsx server.ts`
- Web build: `node scripts/build-windows-zip.mjs && vite build`
- Typecheck / Lint: `tsc --noEmit`
- Electron build: `tsc -p tsconfig.electron.json --noEmit && node scripts/build-electron.mjs`
- Unit & regression tests: `npx tsx --test tests/*.test.ts` (15 test suites)
