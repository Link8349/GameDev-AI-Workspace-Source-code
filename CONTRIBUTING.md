# Contributing to GameDev AI Workspace

Thank you for contributing to **GameDev AI Workspace**!

## Development Setup

1. Install **Node.js 22+**, **Git**, and **Gemini CLI**.
2. Clone the repository and install dependencies:
   ```bash
   npm install
   ```
3. Verify your environment passes all checks before making changes:
   ```bash
   npm test
   npm run lint
   npm run build:electron
   ```

## Engineering Guidelines

- **Preserve Local-First Safety:** Never store API keys, tokens, or user credentials in SQLite, `localStorage`, or committed files.
- **Backward-Compatible Migrations:** Any database schema change must be added as a new numbered SQL file in `backend/database/migrations/` (never modify already-released migrations `001` or `002`).
- **Keep Approval Gates Strict:** All mutating filesystem or Git operations initiated by an agent must pass through `PermissionManager` and capture pre-change snapshots.
- **Test Coverage:** Add or update `node:test` unit tests in `tests/` for any backend logic or migration change.

## Pull Requests

1. Create a feature branch from `main` (e.g. `feat/unreal-blueprint-inspector`).
2. Ensure `npm test`, `npm run lint`, and `npm run build` all pass locally.
3. Open a pull request describing what changed, why, and how you tested it.
