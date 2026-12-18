# Change Impact Map (Source-Generated)

Maps core modules to their direct dependents and targeted test suites so AI sessions inspect only affected files.

## Feature Area -> Minimal File & Test Slice
| Feature Area | Core Files to Inspect | Targeted Test Suite(s) |
|---|---|---|
| Token Efficiency & Benchmarks | `shared/tokenTypes.ts`, `backend/tokens/*`, `src/components/TokenBenchmarkWorkspace.tsx` | `tests/tokenEfficiencyBenchmark.test.ts` |
| Gemini CLI & Context Builder | `backend/agent/geminiAdapter.ts`, `backend/agent/contextSelector.ts`, `backend/tokens/contextEngineering.ts` | `tests/bugFixesRegression.test.ts`, `tests/tokenEfficiencyBenchmark.test.ts` |
| Deterministic Execution & Providers | `backend/execution/executionController.ts`, `backend/execution/stateMachine.ts`, `backend/execution/stateFingerprint.ts` | `tests/securityHardening.test.ts`, `tests/hybridProviders.test.ts`, `tests/orcaSessionsAndSwitching.test.ts` |
| Team Collaboration & Knowledge | `backend/team/teamService.ts`, `backend/team/conflictAnalyzer.ts`, `backend/tokens/memoryOptimization.ts` | `tests/teamCollaboration.test.ts` |
| Art Direction & Contracts | `backend/art/artDirectionCompiler.ts`, `backend/art/artDirectionService.ts` | `tests/artDirectionSystem.test.ts` |
| Animation Studio (2D/Skeletal/3D) | `backend/animation/animationStudioService.ts`, `backend/animation/skeletal2dEngine.ts`, `backend/animation/character3dEngine.ts` | `tests/animationStudio.test.ts`, `tests/skeletal2dAnimation.test.ts`, `tests/character3dAnimation.test.ts` |
| Permissions, Recovery & Path Safety | `backend/permissions/permissionManager.ts`, `backend/history/recoveryService.ts`, `backend/filesystem/pathBoundary.ts` | `tests/pathBoundary.test.ts`, `tests/permissionManager.test.ts`, `tests/sqliteAndRecovery.test.ts` |

## High-Fan-In Shared Modules (Direct Importers)
- `shared/types` <- imported by **60** files (backend/agent/contextSelector.ts, backend/agent/geminiAdapter.ts, backend/animation/animationStudioService.ts, backend/animation/assetProcessingPipeline.ts, backend/animation/character3dEngine.ts, backend/animation/cloudProviderLayer.ts, ...)
- `backend/database/sqliteDatabase` <- imported by **26** files (backend/animation/animationStudioService.ts, backend/art/artDirectionService.ts, backend/execution/executionController.ts, backend/execution/orcaCliProvider.ts, backend/history/recoveryService.ts, backend/permissions/permissionManager.ts, ...)
- `backend/history/recoveryService` <- imported by **14** files (backend/animation/animationStudioService.ts, backend/animation/unityAssetImporter.ts, backend/execution/executionController.ts, electron/main/index.ts, electron/main/ipcHandlers.ts, server.ts, ...)
- `backend/git/gitService` <- imported by **13** files (backend/animation/animationStudioService.ts, backend/animation/unityAssetImporter.ts, backend/execution/executionController.ts, backend/projects/projectService.ts, backend/team/teamService.ts, electron/main/index.ts, ...)
- `backend/team/teamService` <- imported by **13** files (backend/art/artDirectionService.ts, backend/execution/executionController.ts, electron/main/index.ts, electron/main/ipcHandlers.ts, server.ts, tests/animationStudioAndValidator.test.ts, ...)
- `shared/tokenTypes` <- imported by **10** files (backend/agent/geminiAdapter.ts, backend/tokens/benchmarkEngine.ts, backend/tokens/contextEngineering.ts, backend/tokens/memoryOptimization.ts, backend/tokens/orchestrationOptimizer.ts, backend/tokens/pricingAndTelemetry.ts, ...)
- `backend/animation/pngCodec` <- imported by **10** files (backend/animation/animationStudioService.ts, backend/animation/assetProcessingPipeline.ts, backend/animation/character3dEngine.ts, backend/animation/cloudProviderLayer.ts, backend/animation/skeletal2dEngine.ts, backend/animation/unityAssetImporter.ts, ...)
- `backend/animation/cloudProviderLayer` <- imported by **7** files (backend/animation/animationStudioService.ts, backend/animation/unityAssetImporter.ts, server.ts, tests/animationStudioAndValidator.test.ts, tests/bugFixesRegression.test.ts, tests/character3dAnimation.test.ts, ...)
- `backend/execution/providerInterface` <- imported by **7** files (backend/execution/executionController.ts, backend/execution/nativeGeminiProvider.ts, backend/execution/orcaCliProvider.ts, electron/main/index.ts, server.ts, tests/hybridProviderAndWorktree.test.ts, ...)
- `backend/filesystem/pathBoundary` <- imported by **7** files (backend/execution/executionController.ts, backend/filesystem/fileService.ts, backend/git/gitService.ts, backend/history/recoveryService.ts, backend/permissions/permissionManager.ts, integrations/unity/unityAdapter.ts, ...)
- `backend/art/artDirectionService` <- imported by **7** files (electron/main/index.ts, electron/main/ipcHandlers.ts, server.ts, tests/animationStudioAndValidator.test.ts, tests/artDirectionSystem.test.ts, tests/character3dAnimation.test.ts, ...)
- `backend/execution/executionController` <- imported by **7** files (electron/main/index.ts, electron/main/ipcHandlers.ts, server.ts, tests/deterministicExecution.test.ts, tests/hybridProviderAndWorktree.test.ts, tests/orcaProviderAndSwitching.test.ts, ...)
- `backend/animation/assetProcessingPipeline` <- imported by **6** files (backend/animation/animationStudioService.ts, backend/animation/character3dEngine.ts, backend/animation/cloudProviderLayer.ts, backend/animation/skeletal2dEngine.ts, backend/animation/unityAssetImporter.ts, backend/animation/visualConsistencyValidator.ts)
- `backend/art/artDirectionCompiler` <- imported by **6** files (backend/art/artDirectionService.ts, server.ts, tests/animationStudioAndValidator.test.ts, tests/artDirectionSystem.test.ts, tests/character3dAnimation.test.ts, tests/skeletal2dAnimation.test.ts)
- `backend/tokens/tokenRepository` <- imported by **6** files (backend/tokens/benchmarkEngine.ts, backend/tokens/contextEngineering.ts, backend/tokens/memoryOptimization.ts, backend/tokens/orchestrationOptimizer.ts, backend/tokens/tokenEfficiencyService.ts, tests/tokenEfficiencyBenchmark.test.ts)
