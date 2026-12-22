# Caserra — System Architecture

| | |
| --- | --- |
| Status | Living document; describes the system as built on `main` |
| Date | 21 December 2026 |
| Companion | [Product requirements (PRD)](prd.md) — what and why; this document is how |

Caserra is deliberately a **small monolith**: one Node.js process serving
a JSON API and the built web UI on one port, one PostgreSQL database,
evidence files on local disk, and a child process for Playwright
automation. There is no queue, no cache, and no cloud dependency;
PostgreSQL is the only other service. Every architectural choice below serves one
small QA team running the tool on their own machine.

## 1. System context

```mermaid
flowchart LR
    tester["Tester / SDET<br/>(browser)"]
    lead["QA lead<br/>(browser, read summaries)"]
    script["Scripts / CI<br/>(curl, fetch)"]
    caserra["Caserra<br/>one process, one port"]
    sut["System under test<br/>(web app Playwright drives)"]
    jira["Requirement tracker<br/>(Jira etc., link only)"]

    tester -->|"author, run, record"| caserra
    lead -->|"read run summaries"| caserra
    script -->|"JSON API"| caserra
    caserra -->|"Playwright + Chromium"| sut
    caserra -.->|"requirement_link is a URL/key,<br/>no integration"| jira
```

Trust boundary: Caserra has **no authentication yet**. Anyone who can
reach the port can read and change everything and start automation runs
(which execute spec code on the host). The architecture therefore
defaults to loopback everywhere and hardens the browser-facing surface
(§7); networked team use waits for authentication (PRD NFR-4).

## 2. Containers and components

The repository is an npm-workspaces monorepo with three apps. Only one
of them is a long-running server.

```mermaid
flowchart TB
    subgraph browser["Browser"]
        spa["apps/web<br/>React 19 + Vite SPA<br/>App.tsx views, api.ts client"]
    end

    subgraph process["Caserra process (Node.js 22+, TypeScript)"]
        guards["security.ts<br/>Host / Origin guards + CORS"]
        routes["routes.ts<br/>JSON API (/api/*, /health)"]
        static["static.ts<br/>serves built web UI at /"]
        runner["runner.ts<br/>Playwright child-process runner"]
        uploads["uploads.ts<br/>evidence files on disk"]
        dbmod["db.ts<br/>pg pool, transactions, migrations"]
    end

    postgres[("PostgreSQL")]

    subgraph disk["Local disk"]
        files[("data/uploads/<br/>evidence bytes")]
        logs[("data/automation-logs/<br/>runner logs")]
    end

    subgraph automation["apps/automation"]
        specs["specs/*.spec.ts<br/>Playwright tests"]
        chromium["Chromium<br/>(Playwright)"]
    end

    spa -->|"same-origin fetch<br/>or Vite proxy in dev"| guards
    guards --> routes
    guards --> static
    routes --> dbmod
    routes --> uploads
    routes --> runner
    dbmod --> postgres
    uploads --> files
    runner --> logs
    runner -->|"spawn: playwright test"| specs
    specs --> chromium
    runner -->|"parse JSON report,<br/>upsert results + evidence"| dbmod
```

### 2.1 `apps/api` — the server

Fastify 5 on Node.js 22+, TypeScript, ESM. Module map:

| Module | Responsibility |
| --- | --- |
| `src/index.ts` | Composition root: registers guards, CORS, multipart (10 MiB cap), routes, static UI; opens the DB first (waits up to 30 s for it), fails stale automation runs, listens on `HOST:PORT` (default `127.0.0.1:3001`) |
| `src/security.ts` | Browser-request hardening: Host allow-list, Origin check on writes, CORS allow-list (§7) |
| `src/routes.ts` | All HTTP endpoints: projects, suites, cases (incl. move/reorder/archive), runs, results, attachments, automation runs. Validation and error shape `{ "error": ... }` live here |
| `src/db.ts` | `pg` connection pool, `all`/`get`/`run`/`tx` helpers over plain SQL, startup wait, migration runner (one transaction, one process at a time), authoring lock |
| `src/runCases.ts` | Run case snapshots: copy a suite's active cases into a run at creation, in one transaction |
| `src/caseKeys.ts` | Readable case IDs: project key rules and derivation, per-project case number allocation |
| `src/summary.ts` | Pure run-summary counting (total/passed/failed/blocked/skipped/untested) |
| `src/uploads.ts` | Evidence storage: server-generated file names, metadata rows, 10 MiB limit, delete removes row + file |
| `src/runner.ts` | Automation runner: spawn Playwright, stream log, parse JSON report, map tests to cases, attach log/report/screenshots as evidence |
| `src/static.ts` | Serves `apps/web/dist` via Fastify's not-found handler; API paths keep JSON 404s; path traversal cannot escape the dist directory; hashed assets get immutable caching |
| `src/seed.ts` | Idempotent demo seed (project, smoke suite, 4 cases, 1 completed run); skips when data exists |
| `migrations/*.sql` | Schema, applied once, tracked in `schema_migrations`. `001_init.sql` is the PostgreSQL baseline that replaced seven SQLite migrations; `002_case_tags.sql` adds the job's unknown tag count |

Database access is **asynchronous**, so several requests can be between
a check and a write at the same time. Rules that depend on a check are
held by the database, not by timing:

- **Completed runs stay unchanged.** Every write to a run locks its row
  (`SELECT ... FOR UPDATE`), checks the status, and writes in one
  transaction.
- **One automation job at a time.** A partial unique index allows one
  `in_progress` row in `automation_runs`; the losing start gets 409.
- **Case numbers, order and automation links.** Changes to projects and
  cases take one advisory lock, so they happen one after another. They
  take milliseconds; reads and result recording do not wait.

`concurrency.test.ts` overlaps such requests on purpose.

### 2.2 `apps/web` — the UI

React 19 + Vite single-page app, TypeScript. No router library: view
state (projects → project → suite → run) lives in `App.tsx`, and
`api.ts` is a thin typed `fetch` client using relative URLs, so the same
build works same-origin in production and behind the Vite dev proxy
(`/api` → `127.0.0.1:3001`) in development. The UI holds no business
rules the API does not enforce; anything the UI can do, a script can do
through the same endpoints.

### 2.3 `apps/automation` — the specs

Playwright specs the runner executes, plus `playwright.config.ts`
(JSON reporter to a per-job artifact directory, screenshot only on
failure, one worker, 30 s test timeout). `@playwright/test` is a runtime
dependency so production installs and the Docker image keep the runner.
Bundled specs: a network-free demo spec against a local fixture page,
and a Caserra-UI smoke spec that skips itself when the UI is down.

## 3. Deployment views

### 3.1 Docker (recommended)

Two containers, started together by `compose.yaml`: Caserra and
PostgreSQL.

```mermaid
flowchart LR
    subgraph host["User's machine"]
        browser["Browser"]
        subgraph container["caserra container (non-root)"]
            entry["docker-entrypoint.sh<br/>seed if CASERRA_SEED != 0"]
            api["node apps/api/dist/index.js<br/>HOST=0.0.0.0 PORT=3001"]
            pw["Chromium + Playwright"]
            entry --> api
            api --> pw
        end
        db[("db container<br/>postgres:18")]
        volume[("volume caserra-data<br/>/data: uploads, logs")]
        dbvolume[("volume caserra-db")]
    end
    browser -->|"127.0.0.1:3001 only<br/>(compose default)"| api
    api --> volume
    api --> db
    db --> dbvolume
```

- Multi-stage `Dockerfile` on `node:22-bookworm-slim`: build stage
  (`npm ci`, build API + web, prune dev dependencies), runtime stage
  copies only built artifacts, production `node_modules`, migrations,
  and specs, then installs Chromium with its system libraries.
- `/app/data` is a symlink to the `/data` volume, so uploads and
  automation logs persist together. The database has its own volume.
- Healthcheck polls `GET /health`, which answers 503 while the database
  is unreachable. `compose.yaml` starts Caserra once PostgreSQL is
  healthy, publishes ports on loopback only and restarts
  `unless-stopped`.
- Users can mount their own specs over `/app/apps/automation/specs`.

### 3.2 From source

- **Database:** `docker compose up -d db`, or any PostgreSQL server named
  in `CASERRA_DATABASE_URL`.
- **Development:** two processes — API via `tsx watch` on 3001, Vite dev
  server on 5173 proxying `/api`. Static serving is a no-op without a
  web build.
- **Production:** `npm run build`, then `npm run start:api` — the API
  process serves the built UI itself, same as in Docker.

### 3.3 Configuration

All configuration is environment variables; there is no config file.

| Variable | Default | Purpose |
| --- | --- | --- |
| `HOST` / `PORT` | `127.0.0.1` / `3001` | Bind address (Docker sets `HOST=0.0.0.0` inside the container) |
| `CASERRA_DATABASE_URL` | `postgres://caserra:caserra@127.0.0.1:55432/caserra` | PostgreSQL database; not passed on to Playwright specs |
| `CASERRA_DB_PORT` | `55432` | Compose only: loopback port of the database |
| `CASERRA_UPLOADS_DIR` | `data/uploads` | Evidence bytes |
| `CASERRA_WEB_DIST` | `apps/web/dist` | Built UI the API serves |
| `CASERRA_SEED` | `1` in Docker | `0` skips demo seeding |
| `CASERRA_AUTOMATION_TIMEOUT_MS` | `600000` | Automation run timeout |
| `CASERRA_ALLOWED_ORIGINS` | Vite dev origins | Browser origins allowed cross-origin |
| `CASERRA_ALLOWED_HOSTS` | `localhost,127.0.0.1,::1` | Host names the API answers to |

## 4. Data model

```mermaid
erDiagram
    projects ||--o{ suites : contains
    suites ||--o{ test_cases : contains
    suites ||--o{ runs : "executed as"
    suites ||--o{ automation_runs : "automated as"
    runs ||--o{ run_cases : "snapshots"
    test_cases ||--o{ run_cases : "copied into"
    runs ||--o{ results : records
    test_cases ||--o{ results : "result for"
    results ||--o{ attachments : "evidence on"
    automation_runs |o--|| runs : creates

    projects {
        int id PK
        string key UK "case ID prefix, fixed"
        int next_case_number
        string name
    }
    test_cases {
        int id PK
        string case_key UK "e.g. CHK-12, never changes"
        string title
        string priority "low|medium|high"
        string steps "JSON array"
        string requirement_link
        string automation_spec
        string automation_title
        int sort_order
        int version "increments on edit"
        string archived_at "soft delete"
    }
    run_cases {
        int run_id FK
        int test_case_id FK
        string case_key
        int case_version
        string title "snapshot copy of case fields"
    }
    results {
        int run_id FK
        int test_case_id FK
        string status "passed|failed|blocked|skipped"
        string note
    }
    attachments {
        int result_id FK
        string filename
        string stored_name "server-generated"
        int size
    }
    automation_runs {
        int suite_id FK
        int run_id FK
        string status "in_progress|completed|failed"
        string error
    }
```

Design points that matter:

- **Runs are immutable records.** Creating a run copies the suite's
  active cases into `run_cases` in the same transaction. Run pages,
  summaries, result recording, and automation mapping all read the
  snapshot, so editing, moving, or archiving a case later never rewrites
  a past run.
- **Case IDs are assigned once.** A case gets `<project key>-<n>` when
  it is created, from a per-project counter, in the same transaction as
  the insert. Edits, moves (even across projects) and archiving keep
  it; numbers are never reused; project keys cannot be changed. Runs
  copy the ID into `run_cases`, and results can be recorded by it.
- **Delete is archive.** `test_cases.archived_at` hides a case from its
  suite; results and evidence survive. `results.test_case_id` does not
  cascade.
- **One result per run+case** (`UNIQUE(run_id, test_case_id)`), written
  as an upsert — the same write path serves manual recording and the
  automation runner.
- **Completed runs are locked at the API** (QA review FIND-01): result,
  note, and evidence writes return 409, completion is idempotent, and
  manual writes are also refused while an automation job owns the run.
  Automation links are validated both-or-neither and unique per suite
  (FIND-02/03); stale-job recovery closes the linked run atomically
  (FIND-04). The schema enforces the ERD: one job owns exactly one run (`run_id NOT NULL UNIQUE`) and results reference the
  run snapshot by composite foreign key.
- **Evidence bytes are files, metadata is rows.** The database never
  holds blobs; a client can never choose a storage path.
- **Migrations are forward-only SQL files**, applied once. All pending
  ones share a transaction, so a failure changes nothing.

## 5. Key flows

### 5.1 Manual run

```mermaid
sequenceDiagram
    actor T as Tester
    participant UI as Web UI
    participant API as API (routes.ts)
    participant DB as PostgreSQL

    T->>UI: Start run (name)
    UI->>API: POST /api/suites/:id/runs
    API->>DB: INSERT run + snapshot cases (one transaction)
    API-->>UI: 201 run
    loop per case
        T->>UI: pick status, write note
        UI->>API: POST /api/runs/:id/results (upsert)
        opt evidence
            T->>UI: attach file (≤10 MiB)
            UI->>API: POST /api/results/:id/attachments (multipart)
        end
    end
    T->>UI: Complete run
    UI->>API: PATCH /api/runs/:id {status: completed}
    UI->>API: GET /api/runs/:id
    API-->>UI: run + summary + results (attachment counts)
```

### 5.2 Automation run

```mermaid
sequenceDiagram
    actor T as Tester
    participant UI as Web UI
    participant API as API (routes.ts)
    participant R as runner.ts
    participant PW as Playwright + Chromium
    participant DB as PostgreSQL

    T->>UI: Run automation
    UI->>API: POST /api/suites/:id/automation-run
    API->>R: startAutomationRun(suite)
    alt a run is already in progress
        API-->>UI: 409
    else
        R->>DB: INSERT run + snapshot + job (one transaction)
        R->>R: prepare log + per-job artifact dir (failure = job failed, lock released)
        R->>PW: spawn scoped "playwright test" (CASERRA_JOB_DIR set)
        API-->>UI: 202 {automation_run_id, run_id}
        loop UI polls
            UI->>API: GET /api/automation-runs/:id
            API-->>UI: status + log tail
        end
        PW-->>R: exit + job-<id>/report.json (never a previous job's)
        R->>R: parse report, match (spec, title) exactly
        R->>DB: upsert results, attach log/report/screenshots
        R->>DB: job completed with mapping counts + evidence_error, run completed
    end
```

Failure handling is part of the design: missing Playwright/browser, no
report in the job's own artifact directory, unparseable report, setup
storage failure, and timeout each mark the automation run `failed` with
an actionable message and release the runner lock; the API never
crashes because a spec did. A restart mid-run marks the stale job
`failed` and closes its run at next boot. Test failures are
**results**, not runner errors — a run with failed tests still
completes. Process status, test results, mapping counts
(mapped/missing/unmatched/ambiguous), and evidence completeness
(`evidence_error`) are stored and shown separately, so a passed summary
cannot hide failed evidence storage or a zero-match mapping.

### 5.3 Request lifecycle

Every HTTP request passes the same gauntlet:

1. **Host guard** — `Host` must be allow-listed, else 403 (DNS-rebinding
   defence).
2. **Origin guard** — state-changing requests carrying a foreign
   `Origin` get 403 (cross-site request defence, including simple
   multipart form posts). Requests without `Origin` (curl, CI) pass.
3. **CORS** — headers only for allow-listed origins; the same-origin UI
   needs none.
4. **Routing** — `/health` and `/api/*` to the JSON API; anything else
   falls to the static UI handler, which serves files from the web
   build or the SPA entry point, and JSON 404s for API-shaped paths.

## 6. Storage layout

```text
data/                        (Docker: the /data volume)
  uploads/                   evidence bytes, server-generated names
  automation-logs/<id>.log   runner stdout per automation run
apps/automation/test-results/job-<id>/   per-job Playwright report + output
```

All structured data is in PostgreSQL. Backup = stop Caserra, `pg_dump`
the database **and** copy `uploads/` together; that restores runs,
results, and evidence. The tested commands are in
[getting started](getting-started.md#back-up-and-restore). Raw runner logs
(`automation-logs/`) and per-job artifacts are operational data: include
them if log tails must survive, otherwise they are safe to drop.
Nothing else holds state: no sessions, no cache to warm.

## 7. Security architecture

The threat model is a local tool with no authentication, reachable from
the tester's own browser:

| Threat | Defence |
| --- | --- |
| Hostile website POSTs to `127.0.0.1:3001` from the tester's browser | Origin guard on writes + CORS allow-list (§5.3) |
| DNS rebinding (attacker domain resolving to loopback) | Host allow-list |
| Path traversal via static files or upload names | Dist-directory containment check; server-generated stored names |
| Oversized/malformed uploads | Multipart cap + explicit 10 MiB / empty / multi-file rejection |
| Client choosing code to execute | Automation endpoint takes a suite id only; specs come from the repo folder |
| Accidental network exposure | Loopback defaults in API bind and compose port publishing; warnings in docs |

Explicitly **not** defended yet: anyone who can reach the port directly
(no auth), and spec code itself (it runs with the host user's
permissions, no sandbox). Both are documented, and authentication is
the first post-v0.1 item before any networked deployment.

## 8. Testing architecture

- **Vitest suites** beside the API code (`apps/api/src/__tests__/`),
  each against its own throwaway PostgreSQL database: run summary, case authoring,
  attachments, automation report parsing/mapping, static serving,
  runs/snapshots/archive behaviour, browser-request security, export,
  case IDs, the database layer, and overlapping requests (107 tests at
  the time of writing).
- **Docs examples are executable claims**: the `curl` flows in
  [api.md](api.md) and the Docker stage sequence are re-run against the
  code before release.
- **Demo specs double as a smoke test**: the bundled Playwright specs
  prove the runner end to end with no network.
- Known gap: no Playwright end-to-end suite for Caserra's own UI in CI
  yet (PRD NFR-14).

## 9. Key decisions and trade-offs

| Decision | Why | Trade-off accepted |
| --- | --- | --- |
| Monolith, one process | Small team, one machine; zero ops | No horizontal scaling |
| PostgreSQL from v0.1 | The team phase needs concurrent users; no database switch later | A second service to run; backup is `pg_dump` plus files, not one file copy |
| API serves the web UI | One port/container, same-origin (no CORS in prod) | API process also serves static files (small, cached, hashed assets) |
| Automation executed locally, not imported | The differentiator: results land on cases without CI plumbing | Specs run on the host; one run at a time; execution scoped to the suite's linked specs/titles (`--grep` substring limitation documented) |
| Exact (spec, title) matching | Predictable, no fuzzy mapping surprises | Renaming a test unlinks it until the case is updated; log counts the miss |
| Run snapshots + archive delete | Completed runs are trustworthy records | More storage per run; snapshot backfill for pre-005 runs is best-effort |
| No auth in v0.1, loopback + browser guards | Ship the core loop first | Cannot be shared on a network yet |
| TypeScript everywhere, npm workspaces | One language, shared types by convention, simple repo | Web/API types are duplicated by hand, not a shared package |

## 10. Scaling limits and evolution path

Current design point: **one team, one instance, thousands of cases,
hundreds of runs**. Known limits, in the order they would bite:

1. **Authentication** — required before any shared/networked deployment;
   adds users, sessions, and per-user attribution on results.
2. **Automation throughput** — one run at a time; suite-scoped
   selection shipped, a job queue is the evolution path.
3. **Evidence volume** — files on local disk; object storage only if a
   hosted offering ever exists.
4. **Several API processes** — the database rules above would hold, but
   the runner assumes it is alone: at start it marks every job in
   progress as failed.

None of these are v0.1 work. The architecture's job today is to be
small enough that one maintainer can hold it all, and honest enough
that its limits are written down before users find them.

## Appendix

- [PRD](prd.md) — requirements and v0.1 exit criteria
- [Getting started](getting-started.md) — deployment and configuration
- [Automation](automation.md) — runner behaviour from the user's side
- [API](api.md) — endpoint reference and browser-request rules
- [Roadmap](roadmap.md) — milestones and out-of-scope list
