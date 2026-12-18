# Task Template: Modular Refactoring
- Context to load: Target file + direct importers listed in `CHANGE_IMPACT_MAP.md`.
- Constraints: Preserve all public exports and IPC/REST contracts; do not alter approval, verification, or database behavior.
- Acceptance criteria: All existing tests pass unchanged; `npm run gen:dev-context` updated.
