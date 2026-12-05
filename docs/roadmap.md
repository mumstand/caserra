# Caserra roadmap

The goal of v0.1 is a usable tool for one small QA team, not a feature
checklist. Each milestone ships something a tester can actually use.

## M1 — Skeleton and data model

- Project skeleton: web UI, API, and SQLite storage running locally.
- Data model for projects, suites, test cases, and execution runs.
- Seed data with a small example suite so the app is demoable on day one.

## M2 — Test case authoring

- Create, edit, and organise test cases by suite.
- Steps, expected results, priority, and preconditions per case.
- Link a case to a requirement or story reference.

## M3 — Execution runs

- Start a run for a suite, record pass, fail, blocked, or skipped per case.
- Notes and evidence attached to each result.
- Run summary: what passed, what failed, what is still untested.

## M4 — Automation execution in Caserra

- Run Playwright tests directly from Caserra: pick a suite, press run, and watch the results land on the matching cases.
- Execution happens in Caserra itself, through a local runner first — not by importing a report produced somewhere else.
- Show manual and automated history for a case in one place.
- CSV import for test cases from spreadsheets.

## M5 — First release

- Documentation with worked examples for a small team.
- Docker image for a one-command local setup.
- v0.1 release notes and a public demo project.

## Out of scope for v0.1

- Multi-team permissions and roles.
- Hosted cloud offering.
- AI-generated test cases. (That may come later, as an optional helper,
  never as a replacement for a tester reading the case.)
