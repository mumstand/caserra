# Caserra API

Fastify + TypeScript API backed by SQLite (Node's built-in `node:sqlite`,
no native module to compile).

## Run it

```sh
npm install          # from the repo root
npm run seed -w apps/api   # demo project, suite, cases, and one run
npm run dev -w apps/api    # start on http://127.0.0.1:3001
```

Or from this folder: `npm install && npm run seed && npm run dev`.

The database file lives at `data/caserra.db` (created on first start).
Point `CASERRA_DB` at another path to use a different file, and set
`PORT` to listen on another port.

## Endpoints

| Method | Path | What it does |
| --- | --- | --- |
| GET | `/health` | Liveness check |
| GET / POST | `/api/projects` | List / create projects |
| GET | `/api/projects/:id` | One project |
| GET / POST | `/api/projects/:id/suites` | Suites of a project |
| GET | `/api/suites/:id` | One suite |
| GET / POST | `/api/suites/:id/cases` | Test cases of a suite |
| GET / PATCH / DELETE | `/api/cases/:id` | One test case |
| GET / POST | `/api/suites/:id/runs` | Runs of a suite / start a run |
| GET / PATCH | `/api/runs/:id` | One run with its summary; PATCH completes it |
| POST | `/api/runs/:id/results` | Record (or update) a result for one case in a run |

A run's response carries a `summary` with `total`, `passed`, `failed`,
`blocked`, `skipped`, and `untested` counts.

Recording a result is an upsert keyed by run and test case, so a local
automation runner (milestone M4) can post results as they arrive without
creating duplicates.

## Tests

```sh
npm run test -w apps/api
```

Unit tests cover the run-summary helper. End-to-end coverage arrives
with the Playwright suite in a later milestone.

## Data model

See `migrations/001_init.sql`: `projects`, `suites`, `test_cases`,
`runs`, `results`. Steps are stored as a JSON array in `test_cases.steps`.
