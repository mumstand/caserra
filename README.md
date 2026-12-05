# Caserra

Open-source test case management for small QA teams.

Caserra ties together the three things a small QA team juggles every day:
test case authoring, execution runs with pass/fail tracking, and linking
results back to requirements and automation runs. It is built from real QA
work: test cases that live scattered across Jira tickets, Squash suites, and
Playwright repos, with no simple tool holding them together.

> Status: early. Milestones M1–M4 are done — the skeleton, case
> authoring, evidence attachments, and the local Playwright runner work
> locally. See [docs/roadmap.md](docs/roadmap.md) for what comes next.

## What it will do

- **Author test cases** — steps, expected results, priority, and
  preconditions, organised by suite and linked to a requirement or story.
- **Run executions** — record pass, fail, blocked, and skipped per case,
  with notes and evidence attached to each result.
- **Track coverage** — see at a glance which cases exist, which ran, and
  what is still untested for a release.
- **Run automation** — Playwright tests run directly from Caserra
  through a local runner, and results land on the matching cases, so a
  manual case and its automated twin share one history.
- **Import and export** — bring in cases from CSV and spreadsheets instead
  of retyping them.

## Tech stack

- TypeScript throughout
- Web UI: React + Vite
- API: Node.js + Fastify
- Storage: SQLite for small self-hosted setups
- Tests: Playwright for end-to-end, Vitest for unit tests

The stack is a starting decision, not a promise. It changes if a milestone
proves it wrong.

## Quickstart

Requires Node.js 22 or later.

```sh
npm install
npm run seed     # demo project, smoke suite, 4 test cases, one finished run
npm run dev:api  # API on http://127.0.0.1:3001
npm run dev:web  # web UI on http://localhost:5173 (another terminal)
```

Open http://localhost:5173 and click through the demo project
("Caserra Demo" → "Smoke suite" → "Smoke run #1").

The API stores its SQLite database at `apps/api/data/caserra.db`.
Set `CASERRA_DB` to use a different file and `PORT` to change the port.
Run `npm run build` to build the API and the web app, and
`npm run test` to run the API unit tests.

## Layout

- `apps/web/` — React + Vite front end (projects, suites, cases, runs)
- `apps/api/` — Fastify API, SQLite schema in `migrations/`, seed script
- `apps/automation/` — Playwright specs the local runner executes
- `docs/roadmap.md` — milestones M1–M5 toward v0.1

## Contributing

Small QA teams are the audience, so small contributions count: a typo fix,
a clearer error message, a missing test. Read
[CONTRIBUTING.md](CONTRIBUTING.md) before your first pull request.

## License

MIT. See [LICENSE](LICENSE).
