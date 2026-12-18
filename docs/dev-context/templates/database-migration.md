# Task Template: Database Migration
- Context to load: `DATABASE_SCHEMA.md`, latest SQL file in `backend/database/migrations/`, target repository.
- Constraints: Append-only numbered SQL migration (`012_...sql`); preserve upgrade compatibility from earlier DB versions; never store secrets/credentials in SQLite.
- Acceptance criteria: Migration upgrade test from prior schema version passes with zero data loss.
