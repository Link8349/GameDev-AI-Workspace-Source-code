# Task Template: New Feature
- Context to load: `AI_DEV_CONTEXT.md`, `CHANGE_IMPACT_MAP.md`, target backend/UI module only.
- Required contracts: `shared/types.ts` (or dedicated domain type file), `shared/ipcSchemas.ts`, `server.ts`, `electron/main/ipcHandlers.ts`, `electron/preload/index.ts`, `src/services/browserPreviewAdapter.ts`.
- Acceptance criteria: Targeted unit tests pass, `tsc --noEmit` passes, `npm run build` & `npm run build:electron` pass, no regression in approvals or verification.
