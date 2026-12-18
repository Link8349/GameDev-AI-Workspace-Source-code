# External & Engine Integrations (Source-Generated)

| Integration | Status | Primary Source Modules | Notes |
|---|---|---|---|
| Gemini CLI (`stream-json`) | Active (Desktop) | `backend/agent/geminiAdapter.ts`, `backend/execution/nativeGeminiProvider.ts` | Supports `--resume`, delta context, `usageMetadata` extraction, Windows `.cmd` resolution; never uses `--yolo`. |
| Gemini Cloud Image (`gemini-4-image`) | Active (API key env) | `backend/animation/cloudProviderLayer.ts` | Server-side `GEMINI_API_KEY` only; `response_format: { type: "image" }`, `User-Agent: aistudio-build`. |
| Unity Integration | Active | `backend/projects/unityInspector.ts`, `backend/animation/unity2dImportEngine.ts`, `backend/tokens/orchestrationOptimizer.ts` | Project scanning, 2D/3D Unity import planning/rollback, deterministic `.meta` & compile-log filtering. |
| Unreal Engine | Active (Inspector) | `backend/projects/projectService.ts`, `integrations/unreal/README.md` | Project detection and workspace support. |
| Orca External CLI Provider | Active (Adapter) | `backend/execution/orcaCliProvider.ts` | External session tracking & provider switching with diagnostics. |
| Blender Bridge | Deferred (Not Yet Present) | `backend/tokens/orchestrationOptimizer.ts` (truthful status scaffold) | 0 Blender runtime modules exist; Scenarios 4–5 explicitly tagged `deferred`. |
