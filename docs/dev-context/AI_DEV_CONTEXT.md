# GameDev AI Workspace — Authoritative AI Development Context

Generated from source code on 2026-12-18T11:40:35.648Z | Package v1.2.0 | 96 code/SQL files (647229 est. tokens total).

## Quick Entry Points
- **Web/Preview Backend**: `server.ts` (Express + Vite middleware on port 3000 + SSE `/api/team/events`)
- **Electron Desktop Main**: `electron/main/index.ts`, `electron/main/ipcHandlers.ts`, `electron/preload/index.ts`
- **Frontend SPA**: `src/App.tsx`, `src/services/workspaceClient.ts`, `src/services/browserPreviewAdapter.ts`
- **Shared Contracts**: `shared/types.ts`, `shared/tokenTypes.ts`, `shared/ipcSchemas.ts`
- **Database**: `backend/database/sqliteDatabase.ts` + `backend/database/migrations/001..011`
- **Token Efficiency & Benchmark**: `backend/tokens/` + `src/components/TokenBenchmarkWorkspace.tsx`

## Core Non-Negotiable Architecture Rules
1. **READ/PROPOSE/EXECUTE Boundary**: Agents never silently write files or run commands without human approval.
2. **Deterministic Execution Framework**: SHA-256 plan hashing, state fingerprinting, idempotency cache, Git checkpoints, selective rollback.
3. **Three Separate Knowledge Scopes**: Personal Agent Memory, Shared Project Knowledge, Project Files/Git — never merged.
4. **No Credentials in SQLite**: `app_settings` rejects secret/token/key keys; provider secrets stay in server-side env vars.
5. **Truthful Capabilities**: Unity & Unreal adapters are active; Blender integration is NOT yet implemented (deferred placeholder only).
6. **Provenance Labeling**: Always separate `provider_reported`, `locally_estimated`, and `workflow_proxy` metrics.

## How to Use This Package (Incremental Development)
1. Read `MODULE_MAP.md` and `CHANGE_IMPACT_MAP.md` BEFORE opening large files.
2. Inspect ONLY the targeted modules and matching test files.
3. Follow the relevant task template in `docs/dev-context/templates/`.
4. Run `npx tsx --test tests/<targeted>.test.ts`, then `npx tsc --noEmit && npm run build && npm run build:electron`.
