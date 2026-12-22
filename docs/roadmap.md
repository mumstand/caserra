# Caserra roadmap

The goal of v0.1 is a usable tool for one small QA team, not a feature
checklist. Each milestone ships something a tester can actually use.

## M1 — Skeleton and data model ✅ done

- Project skeleton: web UI, API, and storage running locally (SQLite
  at first, PostgreSQL since M5).
- Data model for projects, suites, test cases, and execution runs.
- Seed data with a small example suite so the app is demoable on day one.

## M2 — Test case authoring ✅ done

- Create, edit, and organise test cases by suite.
- Steps, expected results, priority, and preconditions per case.
- Link a case to a requirement or story reference.

## M3 — Execution runs ✅ done

- Start a run for a suite, record pass, fail, blocked, or skipped per case.
- Notes and evidence attached to each result.
- Run summary: what passed, what failed, what is still untested.

## M4 — Automation execution in Caserra ✅ done

- Run Playwright tests directly from Caserra: pick a suite, press run, and watch the results land on the matching cases.
- Execution happens in Caserra itself, through a local runner first — not by importing a report produced somewhere else.
- Manual and automated runs for a suite sit side by side in its run
  list. A per-case history view is deferred beyond v0.1.
- CSV import for test cases from spreadsheets is deferred beyond v0.1;
  cases are authored in the UI or created through the API for now.

## M5 — First release (in progress)

- ✅ Documentation with worked examples for a small team:
  [getting started](getting-started.md), [automation](automation.md),
  and [API](api.md).
- ✅ One-command local setup with Docker Compose: Caserra and its
  database.
- ✅ PostgreSQL storage from the first release on.
- v0.1 release notes and a public demo project.

## Out of scope for v0.1

- Authentication, multi-user accounts, and multi-team permissions and
  roles. The API binds to `127.0.0.1` by default; keep it local.
- CSV import and a per-case history view (see M4). Export is in:
  a suite's cases and a run's results download as CSV or JSON
  ([API](api.md#export-to-a-spreadsheet)).
- Hosted cloud offering.
- AI-generated test cases. (That may come later, as an optional helper,
  never as a replacement for a tester reading the case.)
