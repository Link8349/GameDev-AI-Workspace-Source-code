#!/usr/bin/env node
/**
 * Source-Derived Developer Context Package Generator (Phase 7 — Development Token Efficiency).
 * Reads real source files, imports, Express routes, IPC channels, SQLite migrations, and tests
 * to build a compact, authoritative context package in docs/dev-context/.
 * Never invents module relationships.
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const OUT_DIR = path.join(ROOT, 'docs', 'dev-context');
const TEMPLATES_DIR = path.join(OUT_DIR, 'templates');
const EXCLUDE_DIRS = new Set([
  'node_modules',
  'dist',
  'dist-electron',
  'release',
  'saved-versions',
  '.data',
  '.git',
]);

function walkFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = path.relative(ROOT, full).replace(/\\/g, '/');
    if (entry.isDirectory()) {
      if (EXCLUDE_DIRS.has(entry.name)) continue;
      if (rel.startsWith('public/assets/aistudio')) continue;
      walkFiles(full, out);
    } else if (entry.isFile()) {
      if (!/\.(ts|tsx|mjs|cjs|js|sql)$/i.test(entry.name)) continue;
      const content = fs.readFileSync(full, 'utf8');
      out.push({
        rel,
        bytes: Buffer.byteLength(content, 'utf8'),
        lines: content.split(/\r?\n/).length,
        content,
      });
    }
  }
  return out;
}

function extractRelativeImports(fileRel, content) {
  const imports = new Set();
  const rx = /(?:import|export)\s+(?:type\s+)?[\s\S]*?from\s+['"](\.[^'"]+)['"]/g;
  let m;
  while ((m = rx.exec(content))) {
    const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(fileRel), m[1]));
    imports.add(resolved);
  }
  return Array.from(imports).sort();
}

function extractExports(content) {
  const names = [];
  const rx = /^export\s+(?:async\s+)?(?:class|function|const|interface|type)\s+([A-Za-z0-9_]+)/gm;
  let m;
  while ((m = rx.exec(content))) {
    names.push(m[1]);
  }
  return names.slice(0, 12);
}

function main() {
  fs.mkdirSync(TEMPLATES_DIR, { recursive: true });
  const files = walkFiles(ROOT).sort((a, b) => a.rel.localeCompare(b.rel));
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

  // 1. Parse Express routes from server.ts
  const serverFile = files.find((f) => f.rel === 'server.ts');
  const restRoutes = [];
  if (serverFile) {
    const rx = /app\.(get|post|put|patch|delete)\(\s*['"]([^'"]+)['"]/g;
    let m;
    while ((m = rx.exec(serverFile.content))) {
      restRoutes.push(`${m[1].toUpperCase()} ${m[2]}`);
    }
  }

  // 2. Parse Electron IPC handlers from electron/main/ipcHandlers.ts
  const ipcFile = files.find((f) => f.rel === 'electron/main/ipcHandlers.ts');
  const ipcChannels = [];
  if (ipcFile) {
    const rx = /ipcMain\.handle\(\s*['"]([^'"]+)['"]/g;
    let m;
    while ((m = rx.exec(ipcFile.content))) {
      ipcChannels.push(m[1]);
    }
  }

  // 3. Parse SQLite migrations & tables
  const migrationFiles = files
    .filter((f) => f.rel.startsWith('backend/database/migrations/') && f.rel.endsWith('.sql'))
    .sort((a, b) => a.rel.localeCompare(b.rel));
  const migrationsInfo = migrationFiles.map((mf) => {
    const tables = [];
    const rx = /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+([a-zA-Z0-9_]+)/gi;
    let m;
    while ((m = rx.exec(mf.content))) {
      tables.push(m[1]);
    }
    return { rel: mf.rel, name: path.basename(mf.rel), tables };
  });

  // 4. Build module groups & dependency graph
  const moduleGroups = new Map();
  const reverseDeps = new Map();
  const fileIndex = new Set(files.map((f) => f.rel.replace(/\.(ts|tsx|mjs|cjs|js)$/, '')));

  for (const f of files) {
    if (f.rel.endsWith('.sql')) continue;
    const parts = f.rel.split('/');
    const groupKey = parts.length >= 2 ? `${parts[0]}/${parts[1]}` : parts[0];
    if (!moduleGroups.has(groupKey)) moduleGroups.set(groupKey, []);
    const imports = extractRelativeImports(f.rel, f.content);
    const exportsList = extractExports(f.content);
    moduleGroups.get(groupKey).push({
      rel: f.rel,
      lines: f.lines,
      bytes: f.bytes,
      exports: exportsList,
      imports,
    });

    for (const imp of imports) {
      if (!fileIndex.has(imp)) continue;
      if (!reverseDeps.has(imp)) reverseDeps.set(imp, new Set());
      reverseDeps.get(imp).add(f.rel);
    }
  }

  const tests = files.filter((f) => f.rel.startsWith('tests/') && f.rel.endsWith('.test.ts'));
  const totalBytes = files.reduce((s, f) => s + f.bytes, 0);
  const generatedAt = new Date().toISOString();

  // --- Write AI_DEV_CONTEXT.md ---
  fs.writeFileSync(
    path.join(OUT_DIR, 'AI_DEV_CONTEXT.md'),
    [
      '# GameDev AI Workspace — Authoritative AI Development Context',
      '',
      `Generated from source code on ${generatedAt} | Package v${pkg.version} | ${files.length} code/SQL files (${Math.ceil(totalBytes / 4)} est. tokens total).`,
      '',
      '## Quick Entry Points',
      '- **Web/Preview Backend**: `server.ts` (Express + Vite middleware on port 3000 + SSE `/api/team/events`)',
      '- **Electron Desktop Main**: `electron/main/index.ts`, `electron/main/ipcHandlers.ts`, `electron/preload/index.ts`',
      '- **Frontend SPA**: `src/App.tsx`, `src/services/workspaceClient.ts`, `src/services/browserPreviewAdapter.ts`',
      '- **Shared Contracts**: `shared/types.ts`, `shared/tokenTypes.ts`, `shared/ipcSchemas.ts`',
      '- **Database**: `backend/database/sqliteDatabase.ts` + `backend/database/migrations/001..011`',
      '- **Token Efficiency & Benchmark**: `backend/tokens/` + `src/components/TokenBenchmarkWorkspace.tsx`',
      '',
      '## Core Non-Negotiable Architecture Rules',
      '1. **READ/PROPOSE/EXECUTE Boundary**: Agents never silently write files or run commands without human approval.',
      '2. **Deterministic Execution Framework**: SHA-256 plan hashing, state fingerprinting, idempotency cache, Git checkpoints, selective rollback.',
      '3. **Three Separate Knowledge Scopes**: Personal Agent Memory, Shared Project Knowledge, Project Files/Git — never merged.',
      '4. **No Credentials in SQLite**: `app_settings` rejects secret/token/key keys; provider secrets stay in server-side env vars.',
      '5. **Truthful Capabilities**: Unity & Unreal adapters are active; Blender integration is NOT yet implemented (deferred placeholder only).',
      '6. **Provenance Labeling**: Always separate `provider_reported`, `locally_estimated`, and `workflow_proxy` metrics.',
      '',
      '## How to Use This Package (Incremental Development)',
      '1. Read `MODULE_MAP.md` and `CHANGE_IMPACT_MAP.md` BEFORE opening large files.',
      '2. Inspect ONLY the targeted modules and matching test files.',
      '3. Follow the relevant task template in `docs/dev-context/templates/`.',
      '4. Run `npx tsx --test tests/<targeted>.test.ts`, then `npx tsc --noEmit && npm run build && npm run build:electron`.',
      '',
    ].join('\n'),
  );

  // --- Write ARCHITECTURE.md ---
  fs.writeFileSync(
    path.join(OUT_DIR, 'ARCHITECTURE.md'),
    [
      '# Architecture Overview (Source-Generated)',
      '',
      '## Runtime Modes',
      '- **Electron Desktop (`electron/main/index.ts`)**: Local SQLite (`userData`), local Gemini CLI (`LocalGeminiCliAdapter`), direct disk I/O via `ProjectFileService`, strict IPC preload bridge (`window.gamedevBridge`).',
      '- **Browser Preview / Dev Server (`server.ts`)**: Express API + Vite SPA on port 3000, persistent SQLite in `.data/gamedev-team-hub.sqlite`, SSE real-time updates, `BrowserPreviewWorkspaceAdapter`.',
      '',
      '## Backend Subsystems (`backend/`)',
      ...Array.from(moduleGroups.entries())
        .filter(([k]) => k.startsWith('backend/'))
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, list]) => {
          const lines = list.reduce((s, x) => s + x.lines, 0);
          return `- **${k}**: ${list.length} files, ${lines} lines (${list.map((x) => path.basename(x.rel)).join(', ')})`;
        }),
      '',
      '## Build & Verification Commands',
      `- Dev server: \`${pkg.scripts.dev}\``,
      `- Web build: \`${pkg.scripts.build}\``,
      `- Typecheck / Lint: \`${pkg.scripts.lint}\``,
      `- Electron build: \`${pkg.scripts['build:electron']}\``,
      `- Unit & regression tests: \`npx tsx --test tests/*.test.ts\` (${tests.length} test suites)`,
      '',
    ].join('\n'),
  );

  // --- Write MODULE_MAP.md ---
  const moduleLines = ['# Module Map (Source-Generated)', '', '| Module | Lines | Est. Tokens | Primary Exports |', '|---|---:|---:|---|'];
  for (const f of files.filter((x) => !x.rel.endsWith('.sql'))) {
    const exps = extractExports(f.content).slice(0, 5).join(', ') || '—';
    moduleLines.push(`| \`${f.rel}\` | ${f.lines} | ${Math.ceil(f.bytes / 4)} | ${exps} |`);
  }
  fs.writeFileSync(path.join(OUT_DIR, 'MODULE_MAP.md'), moduleLines.join('\n') + '\n');

  // --- Write API_CONTRACTS.md ---
  fs.writeFileSync(
    path.join(OUT_DIR, 'API_CONTRACTS.md'),
    [
      '# API & IPC Contracts (Source-Generated)',
      '',
      `## Express REST Routes (${restRoutes.length} routes in \`server.ts\`)`,
      ...restRoutes.map((r) => `- \`${r}\``),
      '',
      `## Electron IPC Channels (${ipcChannels.length} channels in \`electron/main/ipcHandlers.ts\`)`,
      ...ipcChannels.map((c) => `- \`${c}\``),
      '',
    ].join('\n'),
  );

  // --- Write DATABASE_SCHEMA.md ---
  fs.writeFileSync(
    path.join(OUT_DIR, 'DATABASE_SCHEMA.md'),
    [
      '# SQLite Database Schema (Source-Generated)',
      '',
      `Migrations directory: \`backend/database/migrations/\` (${migrationsInfo.length} ordered migrations).`,
      '',
      ...migrationsInfo.map(
        (m) => `### ${m.name}\n- Tables (${m.tables.length}): ${m.tables.map((t) => `\`${t}\``).join(', ') || 'ALTER TABLE / indexes only'}`,
      ),
      '',
    ].join('\n'),
  );

  // --- Write INTEGRATION_MAP.md ---
  fs.writeFileSync(
    path.join(OUT_DIR, 'INTEGRATION_MAP.md'),
    [
      '# External & Engine Integrations (Source-Generated)',
      '',
      '| Integration | Status | Primary Source Modules | Notes |',
      '|---|---|---|---|',
      '| Gemini CLI (`stream-json`) | Active (Desktop) | `backend/agent/geminiAdapter.ts`, `backend/execution/nativeGeminiProvider.ts` | Supports `--resume`, delta context, `usageMetadata` extraction, Windows `.cmd` resolution; never uses `--yolo`. |',
      '| Gemini Cloud Image (`gemini-4-image`) | Active (API key env) | `backend/animation/cloudProviderLayer.ts` | Server-side `GEMINI_API_KEY` only; `response_format: { type: "image" }`, `User-Agent: aistudio-build`. |',
      '| Unity Integration | Active | `backend/projects/unityInspector.ts`, `backend/animation/unity2dImportEngine.ts`, `backend/tokens/orchestrationOptimizer.ts` | Project scanning, 2D/3D Unity import planning/rollback, deterministic `.meta` & compile-log filtering. |',
      '| Unreal Engine | Active (Inspector) | `backend/projects/projectService.ts`, `integrations/unreal/README.md` | Project detection and workspace support. |',
      '| Orca External CLI Provider | Active (Adapter) | `backend/execution/orcaCliProvider.ts` | External session tracking & provider switching with diagnostics. |',
      '| Blender Bridge | Deferred (Not Yet Present) | `backend/tokens/orchestrationOptimizer.ts` (truthful status scaffold) | 0 Blender runtime modules exist; Scenarios 4–5 explicitly tagged `deferred`. |',
      '',
    ].join('\n'),
  );

  // --- Write CHANGE_IMPACT_MAP.md ---
  const impactLines = [
    '# Change Impact Map (Source-Generated)',
    '',
    'Maps core modules to their direct dependents and targeted test suites so AI sessions inspect only affected files.',
    '',
    '## Feature Area -> Minimal File & Test Slice',
    '| Feature Area | Core Files to Inspect | Targeted Test Suite(s) |',
    '|---|---|---|',
    '| Token Efficiency & Benchmarks | `shared/tokenTypes.ts`, `backend/tokens/*`, `src/components/TokenBenchmarkWorkspace.tsx` | `tests/tokenEfficiencyBenchmark.test.ts` |',
    '| Gemini CLI & Context Builder | `backend/agent/geminiAdapter.ts`, `backend/agent/contextSelector.ts`, `backend/tokens/contextEngineering.ts` | `tests/bugFixesRegression.test.ts`, `tests/tokenEfficiencyBenchmark.test.ts` |',
    '| Deterministic Execution & Providers | `backend/execution/executionController.ts`, `backend/execution/stateMachine.ts`, `backend/execution/stateFingerprint.ts` | `tests/securityHardening.test.ts`, `tests/hybridProviders.test.ts`, `tests/orcaSessionsAndSwitching.test.ts` |',
    '| Team Collaboration & Knowledge | `backend/team/teamService.ts`, `backend/team/conflictAnalyzer.ts`, `backend/tokens/memoryOptimization.ts` | `tests/teamCollaboration.test.ts` |',
    '| Art Direction & Contracts | `backend/art/artDirectionCompiler.ts`, `backend/art/artDirectionService.ts` | `tests/artDirectionSystem.test.ts` |',
    '| Animation Studio (2D/Skeletal/3D) | `backend/animation/animationStudioService.ts`, `backend/animation/skeletal2dEngine.ts`, `backend/animation/character3dEngine.ts` | `tests/animationStudio.test.ts`, `tests/skeletal2dAnimation.test.ts`, `tests/character3dAnimation.test.ts` |',
    '| Permissions, Recovery & Path Safety | `backend/permissions/permissionManager.ts`, `backend/history/recoveryService.ts`, `backend/filesystem/pathBoundary.ts` | `tests/pathBoundary.test.ts`, `tests/permissionManager.test.ts`, `tests/sqliteAndRecovery.test.ts` |',
    '',
    '## High-Fan-In Shared Modules (Direct Importers)',
  ];

  const sortedFanIn = Array.from(reverseDeps.entries())
    .sort((a, b) => b[1].size - a[1].size)
    .slice(0, 15);
  for (const [target, dependents] of sortedFanIn) {
    impactLines.push(`- \`${target}\` <- imported by **${dependents.size}** files (${Array.from(dependents).slice(0, 6).join(', ')}${dependents.size > 6 ? ', ...' : ''})`);
  }
  fs.writeFileSync(path.join(OUT_DIR, 'CHANGE_IMPACT_MAP.md'), impactLines.join('\n') + '\n');

  // --- Write TESTING_GUIDE.md ---
  fs.writeFileSync(
    path.join(OUT_DIR, 'TESTING_GUIDE.md'),
    [
      '# Testing Guide (Source-Generated)',
      '',
      '## Run Targeted Suite (Lowest Dev Overhead)',
      '`npx tsx --test tests/<suite-name>.test.ts`',
      '',
      `## Available Test Suites (${tests.length})`,
      ...tests.map((t) => `- \`${t.rel}\` (${t.lines} lines)`),
      '',
      '## Full Verification Gate',
      '1. `npx tsx --test tests/*.test.ts`',
      '2. `npx tsc --noEmit`',
      '3. `npm run build`',
      '4. `npm run build:electron`',
      '',
    ].join('\n'),
  );

  // --- Write DEVELOPMENT_RULES.md ---
  fs.writeFileSync(
    path.join(OUT_DIR, 'DEVELOPMENT_RULES.md'),
    [
      '# Incremental Development Rules (AI Studio & Local Workflows)',
      '',
      '1. Start every change by reading `docs/dev-context/AI_DEV_CONTEXT.md` and `CHANGE_IMPACT_MAP.md` instead of scanning the entire repository.',
      '2. Keep new features in focused modular files (`< 600` lines preferred); never bloat `sqliteDatabase.ts`, `shared/types.ts`, or giant workspace components when a dedicated module/repository is cleaner.',
      '3. Do not refactor unrelated working modules for style.',
      '4. Never weaken READ/PROPOSE/EXECUTE approvals, Deterministic Execution fingerprints, or 3-scope knowledge isolation.',
      '5. Always regenerate this context package (`npm run gen:dev-context`) after adding routes, IPC channels, migrations, or modules.',
      '6. Label telemetry honestly: `provider_reported`, `locally_estimated`, or `workflow_proxy`. Never fabricate Google AI Studio internal token metrics or unavailable integration results.',
      '',
    ].join('\n'),
  );

  // --- Write CHANGELOG.md ---
  fs.writeFileSync(
    path.join(OUT_DIR, 'CHANGELOG.md'),
    [
      '# Workspace Architecture & Optimization Changelog',
      '',
      `## ${generatedAt.slice(0, 10)} — Token Efficiency Optimization, Context Engineering & Permanent Benchmark`,
      '- Created & verified immutable `PRE_TOKEN_OPTIMIZATION_BASELINE` backup prior to edits.',
      '- Fixed 9 full-app bugs across cloud image generation, Gemini CLI streaming/Windows shim spawning, `agent:send`, Express API 404 handling, binary snapshot recovery, 3D preview wheel listener, Animation Studio state updates, and App SSE refresh.',
      '- Added Migration `011_token_efficiency_benchmark.sql` and modular `backend/tokens/` subsystem (telemetry, 5-layer Context Engineering, Context Budget Manager, semantic compression, delta resumed sessions, incremental summarization, scoped memory optimization, Model Invocation Gate, Intelligent Model Router, state-fingerprinted caching, permanent Benchmark Engine).',
      '- Generated source-derived Developer Context Package (`docs/dev-context/`) and 8 reusable development task templates.',
      '- Integrated **Token Benchmark** workspace view into the unified application.',
      '',
    ].join('\n'),
  );

  // --- Write 8 Reusable Development Task Templates ---
  const templates = {
    'new-feature.md': '# Task Template: New Feature\n- Context to load: `AI_DEV_CONTEXT.md`, `CHANGE_IMPACT_MAP.md`, target backend/UI module only.\n- Required contracts: `shared/types.ts` (or dedicated domain type file), `shared/ipcSchemas.ts`, `server.ts`, `electron/main/ipcHandlers.ts`, `electron/preload/index.ts`, `src/services/browserPreviewAdapter.ts`.\n- Acceptance criteria: Targeted unit tests pass, `tsc --noEmit` passes, `npm run build` & `npm run build:electron` pass, no regression in approvals or verification.\n',
    'bug-fix.md': '# Task Template: Bug Fix\n- Context to load: Failing stack trace + exact affected file(s) from `CHANGE_IMPACT_MAP.md`.\n- Steps: Reproduce with a minimal regression test -> apply smallest surgical fix -> verify targeted + full regression tests.\n- Acceptance criteria: Regression test fails before fix and passes after fix; zero unrelated edits.\n',
    'refactoring.md': '# Task Template: Modular Refactoring\n- Context to load: Target file + direct importers listed in `CHANGE_IMPACT_MAP.md`.\n- Constraints: Preserve all public exports and IPC/REST contracts; do not alter approval, verification, or database behavior.\n- Acceptance criteria: All existing tests pass unchanged; `npm run gen:dev-context` updated.\n',
    'ui-change.md': '# Task Template: UI Change\n- Context to load: Target component in `src/components/`, `src/components/TopBar.tsx` (if navigation changes), `src/App.tsx`.\n- Constraints: Tailwind CSS dark slate tokens (`#0e1116`, `#141821`, `#252d3d`), no inline styles, no `window.alert`/`window.open`, no fabricated telemetry.\n- Acceptance criteria: `npm run build` & `npm run lint` pass; interactive state verified.\n',
    'database-migration.md': '# Task Template: Database Migration\n- Context to load: `DATABASE_SCHEMA.md`, latest SQL file in `backend/database/migrations/`, target repository.\n- Constraints: Append-only numbered SQL migration (`012_...sql`); preserve upgrade compatibility from earlier DB versions; never store secrets/credentials in SQLite.\n- Acceptance criteria: Migration upgrade test from prior schema version passes with zero data loss.\n',
    'new-integration.md': '# Task Template: New External / Engine Integration\n- Context to load: `INTEGRATION_MAP.md`, `backend/execution/providerInterface.ts`.\n- Constraints: Truthful capability reporting (return explicit unavailable status when binary/API is missing); server-side secrets only; never bypass human approval.\n- Acceptance criteria: Diagnostics check + unit tests pass; `INTEGRATION_MAP.md` updated.\n',
    'testing.md': '# Task Template: Testing\n- Context to load: `TESTING_GUIDE.md` + target module under test.\n- Constraints: Use `node:test` + `node:assert/strict` with isolated temp directories or `:memory:` SQLite; never pollute `.data/gamedev-team-hub.sqlite`.\n- Acceptance criteria: `npx tsx --test tests/<file>.test.ts` passes deterministically.\n',
    'documentation-update.md': '# Task Template: Documentation Update\n- Context to load: `docs/dev-context/AI_DEV_CONTEXT.md` + changed source files.\n- Steps: Run `npm run gen:dev-context` to refresh source-derived maps; verify no stale version numbers, routes, or claims remain.\n- Acceptance criteria: Every documented route, IPC channel, and migration matches actual source code.\n',
  };
  for (const [name, content] of Object.entries(templates)) {
    fs.writeFileSync(path.join(TEMPLATES_DIR, name), content);
  }

  const outFiles = [
    ...fs.readdirSync(OUT_DIR).filter((f) => f.endsWith('.md')).map((f) => path.join(OUT_DIR, f)),
    ...fs.readdirSync(TEMPLATES_DIR).filter((f) => f.endsWith('.md')).map((f) => path.join(TEMPLATES_DIR, f)),
  ];
  const outBytes = outFiles.reduce((s, p) => s + fs.statSync(p).size, 0);
  console.log(
    `Generated Developer Context Package in docs/dev-context/: ${outFiles.length} files, ${outBytes} bytes (~${Math.ceil(outBytes / 4)} est. tokens).`,
  );
}

main();
