# Task Template: Bug Fix
- Context to load: Failing stack trace + exact affected file(s) from `CHANGE_IMPACT_MAP.md`.
- Steps: Reproduce with a minimal regression test -> apply smallest surgical fix -> verify targeted + full regression tests.
- Acceptance criteria: Regression test fails before fix and passes after fix; zero unrelated edits.
