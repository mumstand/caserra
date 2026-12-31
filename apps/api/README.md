# Caserra API

Fastify + TypeScript API backed by PostgreSQL (the `pg` driver and plain
SQL, no ORM).

## Run it

```sh
docker compose up -d db    # from the repo root: PostgreSQL in Docker
npm install
npm run seed -w apps/api   # demo project, suite, cases, and one run
npm run dev -w apps/api    # start on http://127.0.0.1:3001
```

Or from this folder: `npm install && npm run seed && npm run dev`.

`CASERRA_DATABASE_URL` names the database; the default,
`postgres://caserra:caserra@127.0.0.1:55432/caserra`, is the one Compose
starts. The schema is created on first start. If PostgreSQL is not up
yet, the API waits 30 seconds for it and then stops with a message. Set
`PORT` to listen on another port. When a web build exists at
`apps/web/dist` (or `CASERRA_WEB_DIST`), the API also serves the web UI
at `/`, so production and Docker runs are one process on one port; in
development the Vite dev server serves the UI instead.

## Endpoints

| Method | Path | What it does |
| --- | --- | --- |
| GET | `/health` | Health check: 200, or 503 while the database is unreachable |
| GET / POST | `/api/projects` | List / create projects |
| GET | `/api/projects/:id` | One project |
| GET / POST | `/api/projects/:id/suites` | Suites of a project |
| GET | `/api/suites/:id` | One suite |
| GET / POST | `/api/suites/:id/cases` | Test cases of a suite |
| GET / PATCH / DELETE | `/api/cases/:id` | One test case |
| POST | `/api/cases/:id/move` | Move a case to another suite |
| POST | `/api/cases/:id/reorder` | Reorder a case in its suite (`up` / `down`) |
| GET / POST | `/api/suites/:id/runs` | Runs of a suite / start a run |
| GET / PATCH | `/api/runs/:id` | One run with its summary; PATCH completes it |
| POST | `/api/runs/:id/results` | Record (or update) a result for one case in a run |
| POST | `/api/suites/:id/automation-run` | Start a local Playwright run for a suite (202) |
| GET | `/api/suites/:id/automation-runs` | Automation runs of a suite |
| GET | `/api/automation-runs/:id` | One automation run with its log tail |
| GET | `/api/results/:resultId/attachments` | Evidence attached to one result |
| POST | `/api/results/:resultId/attachments` | Upload one evidence file to a result |
| GET | `/api/attachments/:id/download` | Download an evidence file |
| DELETE | `/api/attachments/:id` | Delete an evidence file |

A run's response carries a `summary` with `total`, `passed`, `failed`,
`blocked`, `skipped`, and `untested` counts, and each result carries an
`attachment_count`.

Recording a result is an upsert keyed by run and test case, so the local
automation runner can post results as they arrive without creating
duplicates. Worked `curl` examples for the whole flow are in
[docs/api.md](../../docs/api.md).

## Automation runs

Playwright tests run directly from Caserra through a local runner:

- A test case links to its automation with two fields, `automation_spec`
  (the spec file, e.g. `demo.spec.ts`) and `automation_title` (the test
  title). Cases with either field empty are skipped by the runner and
  stay untested in the automation run.
- `POST /api/suites/:id/automation-run` creates a run named
  `Automation run <date time>`, spawns `npx playwright test` in
  `apps/automation`, and returns 202 immediately with the automation-run
  id and the run id. Poll `GET /api/automation-runs/:id` until the status
  is `completed` or `failed`.
- When Playwright finishes, the runner parses the JSON report
  (`apps/automation/test-results/report.json`) and records each mapped
  result on the matching case (matched on spec file + test title
  exactly). The Playwright stdout log is attached as evidence to each
  failed result (or to the first result if none failed), the JSON report
  to the first result, and any failure screenshots to their failed
  result. Unmatched tests and linked cases with no matching test are
  noted in the log, never recorded as results.
- Only one automation run at a time: a second start while one is running
  returns 409.

Limits: local machine only, no sandboxing — only run specs from the repo
you trust. The browser is installed with `npx playwright install
chromium` inside `apps/automation`. If Playwright or its browser is
missing, the run is marked `failed` with a clear error instead of
crashing the API. The timeout is `CASERRA_AUTOMATION_TIMEOUT_MS`
(default 10 minutes). Runner logs live under `data/automation-logs/`.

## Evidence attachments

Attach screenshots, logs, or text files to a result as proof of what
happened. Upload with a multipart form and one `file` field:

```sh
curl -F "file=@screenshot.png" http://127.0.0.1:3001/api/results/1/attachments
```

- One file per request, at most **10 MiB**. Larger files are rejected
  with 413, and requests with no file (or more than one) with 400.
- Files are stored on disk under the uploads directory, never in the repo:
  `CASERRA_UPLOADS_DIR`, or `data/uploads` by default. The database holds
  only metadata (filename, MIME type, size, upload time). The file on disk
  gets a server-generated name, so a client can never choose its path.
- Deleting an attachment removes both the database row and the file.
  Deleting a test case removes its results, their attachments, and the
  files too.

## Tests

```sh
npm run test -w apps/api
```

The tests need a PostgreSQL server (`docker compose up -d db`, or your own
through `CASERRA_DATABASE_URL`, with a user that may create databases).
Each test file creates its own database and drops it afterwards; the
database named in the URL is not touched.

They cover the run-summary helper, case authoring, attachments, the
automation runner's report parsing and mapping, the database layer, and
requests that arrive at the same time. End-to-end coverage
arrives with the Playwright suite in a later milestone.

## Data model

See `migrations/001_init.sql`: `projects`, `suites`, `test_cases`,
`runs`, `run_cases` (each run's copy of its cases, taken when the run is
created), `results`, `attachments` (evidence metadata) and
`automation_runs`. Steps are stored as a JSON array in
`test_cases.steps`. Deleting a case through the API archives it.

Migrations run once, on start, in one transaction, and are tracked in
`schema_migrations`. `001_init.sql` is the PostgreSQL baseline; the
SQLite migrations that came before it are in the git history.
`002_case_tags.sql` adds `automation_runs.unknown_tag_count` for
Playwright case ID tags (see [Automation](../../docs/automation.md)).
