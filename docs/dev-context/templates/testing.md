# Task Template: Testing
- Context to load: `TESTING_GUIDE.md` + target module under test.
- Constraints: Use `node:test` + `node:assert/strict` with isolated temp directories or `:memory:` SQLite; never pollute `.data/gamedev-team-hub.sqlite`.
- Acceptance criteria: `npx tsx --test tests/<file>.test.ts` passes deterministically.
