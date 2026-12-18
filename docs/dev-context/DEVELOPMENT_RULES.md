# Incremental Development Rules (AI Studio & Local Workflows)

1. Start every change by reading `docs/dev-context/AI_DEV_CONTEXT.md` and `CHANGE_IMPACT_MAP.md` instead of scanning the entire repository.
2. Keep new features in focused modular files (`< 600` lines preferred); never bloat `sqliteDatabase.ts`, `shared/types.ts`, or giant workspace components when a dedicated module/repository is cleaner.
3. Do not refactor unrelated working modules for style.
4. Never weaken READ/PROPOSE/EXECUTE approvals, Deterministic Execution fingerprints, or 3-scope knowledge isolation.
5. Always regenerate this context package (`npm run gen:dev-context`) after adding routes, IPC channels, migrations, or modules.
6. Label telemetry honestly: `provider_reported`, `locally_estimated`, or `workflow_proxy`. Never fabricate Google AI Studio internal token metrics or unavailable integration results.
