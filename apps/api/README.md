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
| GET | `/api/results/:resultId/attachments` | Evidence attached to one result |
| POST | `/api/results/:resultId/attachments` | Upload one evidence file to a result |
| GET | `/api/attachments/:id/download` | Download an evidence file |
| DELETE | `/api/attachments/:id` | Delete an evidence file |

A run's response carries a `summary` with `total`, `passed`, `failed`,
`blocked`, `skipped`, and `untested` counts, and each result carries an
`attachment_count`.

Recording a result is an upsert keyed by run and test case, so a local
automation runner (milestone M4) can post results as they arrive without
creating duplicates.

## Evidence attachments

Attach screenshots, logs, or text files to a result as proof of what
happened. Upload with a multipart form and one `file` field:

```sh
curl -F "file=@screenshot.png" http://127.0.0.1:3001/api/results/1/attachments
```

- One file per request, at most **10 MB**. Larger files are rejected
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

Unit tests cover the run-summary helper. End-to-end coverage arrives
with the Playwright suite in a later milestone.

## Data model

See `migrations/001_init.sql`: `projects`, `suites`, `test_cases`,
`runs`, `results`. Steps are stored as a JSON array in `test_cases.steps`.
Migration `002_authoring.sql` adds `requirement_link` and `sort_order` to
`test_cases`; migration `003_attachments.sql` adds the `attachments` table
for evidence metadata. Migrations run once, tracked in `schema_migrations`.
