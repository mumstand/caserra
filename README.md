# Caserra

Open-source test case management for small QA teams.

Caserra ties together the three things a small QA team juggles every day:
test case authoring, execution runs with pass/fail tracking, and linking
results back to requirements and automation runs. It is built from real QA
work: test cases that live scattered across Jira tickets, Squash suites, and
Playwright repos, with no simple tool holding them together.

> Status: early, pre-v0.1. Milestones M1–M4 are done — the skeleton,
> case authoring, evidence attachments, and the local Playwright runner
> work locally — and M5 documentation and the Docker image are done.
> Release notes and a public demo are still to come.
> See [docs/roadmap.md](docs/roadmap.md). Caserra has no authentication
> yet; run it locally for one small team.

## What it does

- **Author test cases** — steps, expected results, priority, and
  preconditions, organised by suite and linked to a requirement or story.
  Every case gets a readable ID per project, such as `CHK-12`, that never
  changes and shows up in runs and exports.
- **Run executions** — record pass, fail, blocked, and skipped per case,
  with notes and evidence attached to each result.
- **Track coverage** — see at a glance which cases exist, which ran, and
  what is still untested for a release.
- **Run automation** — Playwright tests run directly from Caserra
  through a local runner, and results land on the matching cases in a
  normal run, alongside your manual runs.
- **Export** — download a suite's cases or a run's results as CSV for
  Excel or Google Sheets, or as JSON.
- **Script it** — the web UI is a thin client over a small JSON API, so
  creating cases, recording results, and starting automation runs can
  all be scripted with `curl`.

## Tech stack

- TypeScript throughout
- Web UI: React + Vite
- API: Node.js + Fastify
- Storage: PostgreSQL, started for you by Docker Compose
- Tests: Playwright for end-to-end, Vitest for unit tests

The stack is a starting decision, not a promise. It changes if a milestone
proves it wrong.

## Quickstart with Docker

One command starts Caserra and its PostgreSQL database, demo data and
automation included:

```sh
docker compose up --build
```

Then open http://127.0.0.1:3001. Data lives in named volumes and
survives restarts. The ports are published on loopback only on purpose:
Caserra has no authentication yet. Details and options (empty database,
your own PostgreSQL server, your own Playwright specs) are in
[getting started](docs/getting-started.md#option-a-docker).

## Quickstart from source

Requires Node.js 22 or later and a PostgreSQL server. The first command
starts one in Docker; skip it if you use your own.

```sh
docker compose up -d db
npm install
npm run seed     # demo project, smoke suite, 4 test cases, one finished run
npm run dev:api  # API on http://127.0.0.1:3001
npm run dev:web  # web UI on http://localhost:5173 (another terminal)
```

Open http://localhost:5173 and click through the demo project
("Caserra Demo" → "Smoke suite" → "Smoke run #1"). The
[getting started guide](docs/getting-started.md) walks through the demo
and then a worked example of your own suite, run, and evidence.

The API connects to the database from `docker compose up -d db` by
default. Set `CASERRA_DATABASE_URL` to use another PostgreSQL server and
`PORT` to change the port. Run `npm run build` to build the API and the
web app, and `npm run test` to run the API tests (they need the database
server too, and create and drop their own databases on it).

## Layout

- `apps/web/` — React + Vite front end (projects, suites, cases, runs)
- `apps/api/` — Fastify API, PostgreSQL schema in `migrations/`, seed script
- `apps/automation/` — Playwright specs the local runner executes
- `Dockerfile`, `compose.yaml` — one-command Docker setup
- `docs/` — [getting started](docs/getting-started.md),
  [automation](docs/automation.md), [API](docs/api.md), the
  [roadmap](docs/roadmap.md), the [PRD](docs/prd.md), and the
  [architecture](docs/architecture.md)

## Contributing

Small QA teams are the audience, so small contributions count: a typo fix,
a clearer error message, a missing test. Read
[CONTRIBUTING.md](CONTRIBUTING.md) before your first pull request.

## License

MIT. See [LICENSE](LICENSE).
