# GameDev AI Workspace

![Platform](https://img.shields.io/badge/platform-Windows%2011%20(x64)-0078D6)
![Engines](https://img.shields.io/badge/engines-Unity%206%20%7C%20Unreal%205-222222)
![Migrations](https://img.shields.io/badge/SQLite%20Migrations-001--011-0f766e)
![Tests](https://img.shields.io/badge/tests-80%20passing-16a34a)
![License](https://img.shields.io/badge/license-MIT-green)

**GameDev AI Workspace** is a local-first Windows 11 desktop IDE and web workspace that connects your locally installed **Gemini CLI** agent directly to your **Unity** (primary support) and **Unreal Engine** projects. It combines AI-assisted coding, strict human-in-the-loop approval gates, multi-agent team collaboration, deterministic execution, Art Direction & 2D/3D Animation Studio pipelines, and a built-in Token Efficiency Optimization & Permanent Benchmark system.

---

## Recent Updates (Last Three Releases)

### 1. Token Efficiency Optimization, Context Engineering, Permanent Benchmark & Bug Fixes *(Latest — Migration `011`)*
- **Runtime Token Optimization:** Added a 5-layer Context Engineering pipeline (Core Instructions, Project Context, Task Context, Retrieved Context, Temporary Execution Context) with configurable role/task budgets, semantic compression that preserves exact identifiers and file paths, delta-only `--resume` session context, and incremental conversation summarization.
- **Scoped Memory, Model Routing & Caching:** Preserved the 3-scope memory architecture with verification-status ranking and conflict-safe deduplication; introduced a deterministic Model Invocation Gate, complexity-aware model router, safe read-only batching, state-fingerprinted analysis caching, structured cross-agent handoffs, and deterministic Unity compile-log / `.meta` inspection.
- **Development Workflow Optimization:** Added `npm run gen:dev-context` to generate a compact, source-derived Developer Context Package (`docs/dev-context/`, 18 files including architecture, module, API, schema, integration, and change-impact maps plus 8 reusable task templates) for lower-overhead AI-assisted maintenance.
- **Permanent Token Efficiency Benchmark & Governance:** Integrated the **Token Benchmark** view into the top bar with versioned Suites A–H (Scenarios S01–S12; Blender S04/S05 truthfully marked deferred), immutable `TOKEN_BENCHMARK_BASELINE` vs `TOKEN_BENCHMARK_OPTIMIZED` comparisons, strict provenance labeling (`provider_reported`, `locally_estimated`, `workflow_proxy`), separate API cost reporting, warning-only budget policies, anomaly alerts, and Markdown/JSON report exports.
- **Full-App Bug Fixes:** Fixed 9 bugs across cloud image generation, Gemini CLI trailing-buffer flushing & Windows `.cmd` spawning, binary-safe referenced-file reads and snapshot recovery, Express `/api/*` 404 JSON handling, animation budget project syncing, 3D preview canvas wheel zoom, Animation Studio state updates, and live SSE workspace refresh.

### 2. 3D Character Animation Engine *(Phase 6 / `v1.8.0` — Migration `010`)*
- **3D Skeleton Authoring & Unity Humanoid Mapping:** Added built-in humanoid and quadruped 3D rig builders (`character3dEngine.ts`), Unity Humanoid bone-slot mapping, retargeting topology validation, and 3D forward kinematics.
- **Interactive 3D Preview & Preset Keyframes:** Integrated the interactive `Character3DPreviewCanvas` inside **Animation Studio** alongside procedural preset keyframe synthesis for core locomotion and action clips.
- **Truthful Export & Approval-Gated Unity Import:** Added transparent FBX/export format disclosures and approval-gated, checkpointed Unity 3D asset import and rollback workflows.

### 3. 2D Skeletal Animation Engine *(Phase 5 / `v1.7.0` — Migration `009`)*
- **2D Bone Rigging & Forward Kinematics:** Extended **Animation Studio** (built on Project Art Direction / Art Bible consistency validation from `v1.6.0`) with a dedicated 2D skeletal engine (`skeletal2dEngine.ts`) supporting bone hierarchy authoring, topology checks, and forward kinematics evaluation.
- **Timeline Animation & Unity 2D Export:** Added clip authoring, fixture-verified animation validation, and approval-gated export targeting Unity's `com.unity.2d.animation` package while preserving asset lineage and non-destructive rollback checkpoints.

---

## Key Features

- **Local-First Gemini CLI Integration:** Connects directly to your locally authenticated `gemini` CLI binary—no credential storage in the workspace database and full local control of your game repository.
- **Three-Tier Permission Gates (`READ` / `PROPOSE` / `EXECUTE`):** Keep the AI in read-only exploration, stage proposed edits for review, and execute changes only after explicit human approval.
- **Deterministic Agent Execution & Hybrid Providers:** Configurable Flexible, Controlled, and Strict Deterministic modes, persisted execution state machine, idempotency keys, project state fingerprinting & drift blocking, multi-agent file locks, post-task verification, safe rollback, and audited replay.
- **Interactive Monaco Code Editor & Diff Review:** Inspect every proposed file creation, edit, or deletion in a side-by-side Monaco Diff Viewer and approve or reject per file or per batch.
- **Art Direction & 2D/3D Animation Studio:** Project Art Bible compilation, visual consistency validation, 2D skeletal rigging & Unity 2D Animation export, and 3D humanoid/quadruped rigging with interactive 3D preview.
- **Token Benchmark & Context Engineering Lab:** Live 5-layer context preview (fresh and delta resumed modes), immutable baseline vs optimized comparisons, warning-only token budgets, and exportable benchmark reports.
- **Multi-Agent Team Collaboration:** Team roster & RBAC roles (`owner`, `lead`, `developer`, `reviewer`), independent per-member agents, soft file claims & `.unity`/`.prefab`/`.uasset` overlap detection, shared project intelligence, and live SSE sync.
- **Non-Destructive Git Checkpoints & Binary-Safe Snapshot Rollback:** Captures pre-change file snapshots and Git checkpoints before applying approved changes, with one-click per-file or full-task rollback.

---

## Download & Installation (Windows 11)

### Option A — Prebuilt `.exe` from GitHub Releases
1. Open the [**Releases**](../../releases) page and download the latest Windows 11 installer or portable build.
2. **In-Place Upgrades:** Installing over an existing version automatically preserves your local SQLite database and applies additive migrations (`001` through `011`) cleanly.

### Option B — One-Click Local Build on Windows 11
1. Ensure **Node.js 22+**, **Git for Windows**, and **Gemini CLI** (`gemini --version`) are installed.
2. Clone this repository or extract `GameDev-AI-Workspace-Windows11.zip`.
3. Double-click **`build-windows-exe.bat`** to install dependencies, run the builds, and output both `.exe` files into `release\`.

For detailed setup, PowerShell build commands, and development instructions, see [`docs/WINDOWS_SETUP.md`](./docs/WINDOWS_SETUP.md).

---

## Local Development & Testing

```bash
npm install
npm test               # Run all 80 unit, migration & regression tests across 15 suites
npm run lint           # TypeScript strict check (tsc --noEmit)
npm run gen:dev-context # Regenerate compact docs/dev-context/ package from source code
npm run dev            # Start local web preview & SQLite Hub on http://localhost:3000
npm run build:electron # Compile Electron main & preload bundles + SQLite migrations
```

---

## Project Structure

```text
├── backend/          # Local SQLite database, migrations (001–011), agent, execution, art, animation (2D/3D), tokens, Git, filesystem, permissions, recovery, team services
├── electron/         # Sandboxed Electron main process, preload bridge, IPC handlers, electron-builder config
├── integrations/     # Unity & Unreal Engine project adapters
├── shared/           # Shared TypeScript contracts (types.ts, tokenTypes.ts) and Zod IPC schemas
├── src/              # React + Tailwind + Monaco Editor desktop UI (Editor, Agent, Execution, Art Direction, Animation Studio, Approvals, Team, Token Benchmark)
├── tests/            # Automated node:test unit, migration & regression suites (15 files, 80 tests)
├── docs/             # Architecture, Windows 11 setup, and generated Developer Context Package (docs/dev-context/)
├── scripts/          # Build, Windows zip packaging, and dev-context generator scripts
└── .github/          # Automated Windows EXE build, GitHub Release, and GitHub Pages workflows
```

---

## Documentation

- [Developer Context Package (`docs/dev-context/AI_DEV_CONTEXT.md`)](./docs/dev-context/AI_DEV_CONTEXT.md)
- [Optimization Changelog (`docs/dev-context/CHANGELOG.md`)](./docs/dev-context/CHANGELOG.md)
- [Release Changelog (`CHANGELOG.md`)](./CHANGELOG.md)
- [v1.2.0 Update Guide (`README_UPDATE_v1.2.0.md`)](./README_UPDATE_v1.2.0.md)
- [v1.1.0 Update Guide (`README_UPDATE_v1.1.0.md`)](./README_UPDATE_v1.1.0.md)
- [Windows 11 Setup & Packaging (`docs/WINDOWS_SETUP.md`)](./docs/WINDOWS_SETUP.md)
- [Architecture & Security Model (`docs/ARCHITECTURE.md`)](./docs/ARCHITECTURE.md)
- [Contributing (`CONTRIBUTING.md`)](./CONTRIBUTING.md)

## License

Licensed under the [MIT License](./LICENSE).
