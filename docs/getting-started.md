# Getting started

This guide takes a small QA team from a fresh clone to a completed test
run. It uses the seeded demo first, then builds a small worked example of
your own.

## Option A: Docker

The fastest way to try Caserra. One command starts two containers: a
PostgreSQL database, and Caserra itself with the API, the web UI (served
by the API on the same port), and Chromium for automation runs. The demo
project is seeded on first start.

From a clone of this repository:

```sh
docker compose up --build
```

Open <http://127.0.0.1:3001> and skip to [Tour the demo](#tour-the-demo).

Good to know:

- **Data persists** in two volumes: `caserra-db` (the PostgreSQL
  database) and `caserra-data` (evidence uploads, automation logs).
  `docker compose down` keeps them; `docker compose down -v` deletes
  them.
- **Empty start:** set `CASERRA_SEED` to `"0"` in `compose.yaml` to skip
  the demo project.
- **Your own PostgreSQL:** run only the Caserra image and point it at
  your server. The database must exist; Caserra creates its tables.

  ```sh
  docker build -t caserra:local .
  docker run --rm -p 127.0.0.1:3001:3001 -v caserra-data:/data \
    -e CASERRA_DATABASE_URL=postgres://user:password@host:5432/caserra \
    caserra:local
  ```
- **Loopback only:** `compose.yaml` publishes the ports (3001 for
  Caserra, 55432 for the database) on `127.0.0.1`
  because Caserra has no authentication yet and the database password is
  a fixed default. Anyone who can reach them can read and change everything and start automation runs, so
  think before publishing it more widely.
- **Your own specs:** mount them over the bundled ones. See
  [Automation](automation.md#automation-in-docker).
- **Backup:** see [Back up and restore](#back-up-and-restore).

## Option B: from source

### Requirements

- Node.js 22 or later (`node --version`)
- npm (bundled with Node.js)
- PostgreSQL: the Compose database below, or your own server
- A browser for the web UI
- Chromium for Playwright, only if you want automation runs
  (see [Automation](automation.md))

### Install and run

From the repository root:

```sh
docker compose up -d db   # PostgreSQL on 127.0.0.1:55432
npm install
npm run seed     # demo project, smoke suite, 4 test cases, one finished run
npm run dev:api  # API on http://127.0.0.1:3001
```

To use your own PostgreSQL server, skip the first command, create an
empty database, and set `CASERRA_DATABASE_URL` for the seed and the API
(see [Configuration](#configuration)).

In a second terminal, also from the repository root:

```sh
npm run dev:web  # web UI on http://localhost:5173
```

Open <http://localhost:5173>. The Vite dev server proxies `/api` to the
API on port 3001, so no extra configuration is needed.

Check the API on its own at any time:

```sh
curl http://127.0.0.1:3001/health
# {"ok":true}
```

`npm run seed` is safe to re-run: if the database already has a project,
it prints that it is skipping the seed and changes nothing.

## Tour the demo

1. On **Projects**, open **Caserra Demo**.
2. Open **Smoke suite**. It has four cases, in order:
   *Login with valid credentials*, *Login with wrong password shows an
   error*, *Create a new test case*, and *Run summary counts results*,
   with the case IDs `CAS-1` to `CAS-4` (the demo project's key is
   `CAS`). Each case shows its priority, requirement link (`DEMO-101` …
   `DEMO-104`), preconditions, steps, and expected result. The first two
   cases also show an automation link (`demo.spec.ts` plus a test title).
3. Under **Runs**, open **Smoke run #1**. It is already completed, with
   this summary: total 4, passed 2, failed 1, blocked 0, skipped 1,
   untested 0. The failed case carries the note
   “Save button did not respond on first click.”

That is the whole loop Caserra supports today: project → suite → cases →
run → one result per case, with a note and optional evidence.

## Worked example: your own suite

Say your team tests a small shop and wants a checkout regression suite
before each release.

### 1. Create the project and suite

1. On **Projects**, under **New project**, enter name `Acme Shop`, a
   short description and the key `ACME`, then **Create project**. The
   key starts every case ID in the project (`ACME-1`, `ACME-2`, ...).
   It is optional (left empty, Caserra makes one from the name, here
   `AS`) and cannot be changed later, so IDs people copy stay valid.
2. Open **Acme Shop**. Under **New suite**, enter name
   `Checkout regression`, then **Create suite**.
3. Open **Checkout regression**.

### 2. Add test cases

Under **New test case**, add one case at a time. Only **Title** is
required; everything else can be filled in later with **Edit**. Steps go
one per line.

| Field | Example |
| --- | --- |
| Title | Guest checkout with a valid card |
| Description | A guest buys one item without creating an account. |
| Priority | High |
| Preconditions | A product is in stock; guest checkout is enabled. |
| Requirement link | `SHOP-214` or a full `https://…` story URL |
| Steps | Open the product page ⏎ Add it to the cart ⏎ Check out as guest ⏎ Pay with a valid test card |
| Expected result | The order confirmation page shows an order number. |

Add two more the same way, for example:

- *Declined card shows an error and keeps the cart* (High, `SHOP-215`)
- *Coupon code applies a discount* (Medium, `SHOP-216`)

Each new case gets the next case ID in the project, shown in front of
its title: `ACME-1`, `ACME-2`, `ACME-3`. Use the ID in tickets, bug
reports and test titles; **Find a case** above the list filters the
suite by ID or title.

Useful authoring details:

- **Requirement link** is free text. A value starting with `http://` or
  `https://` renders as a clickable link; anything else, such as
  `SHOP-214`, renders as plain text.
- The ↑ and ↓ buttons reorder cases inside the suite. The order you see
  is the order cases are listed in a run.
- **Move to…** moves a case to another suite in the same project. It
  appears only when the project has another suite.
- A case ID never changes: editing, reordering, moving or deleting the
  case keeps it, and a number is never given to another case.
- **Delete** archives the case: it leaves the suite and is not part of
  new runs, while past runs keep their copy of it, its results and its
  evidence files. There is no undo in the UI.
- Leave **Automation spec** and **Automation test title** empty for
  manual-only cases. [Automation](automation.md) explains the pair.

### 3. Start a manual run

1. In the suite, under **Start a run**, name the run after the build or
   release, for example `Release 1.4 regression`, then **Start run**.
   The button is disabled while the suite has no cases.
2. Open the new run from the **Runs** list. Every case starts untested;
   the summary counts total, passed, failed, blocked, skipped, and
   untested.

### 4. Record results and evidence

For each case, pick a result from **Record result…**:

- `passed` — the expected result happened.
- `failed` — it did not; say what happened instead in the note.
- `blocked` — you could not execute the case (missing build, data, or
  access). The note should name the blocker.
- `skipped` — you deliberately did not run it this time.

The result is saved as soon as you pick a status. A note typed before
that is saved with it; once the case has a result, type or edit the
note and press **Save note** (or Enter). Changing the status on its own
keeps the note already saved, including the error an automation run
wrote. To change a result, pick a status again — recording is an upsert
per run and case, so it replaces the previous status instead of
creating a duplicate.

A run keeps its own copy of each case as it was when the run started.
Editing a case later, moving it to another suite, or deleting it does
not change past runs: deleting a case only archives it, so its results
and evidence stay in every run that used it.

Once a case has a result, an **Evidence** section appears under it.
Attach a screenshot, log, or text file (one file at a time, at most
10 MiB). Evidence is the proof behind a `failed` or `blocked` result:
what you saw, on which build. Attachments can be downloaded again from
the run page, or deleted individually.

### 5. Complete the run and read the summary

When every case has a result — or you have decided the rest stay
untested — click **Complete run**. A completed run no longer accepts
result changes in the UI, and its summary is the release record: for
example total 3, passed 2, failed 1, blocked 0, skipped 0, untested 0
means one checkout case still needs a fix or a retest in a new run.

To share the result outside Caserra, click **CSV (Excel, Google
Sheets)** next to *Export results* on the run page: one row per case
with its status, note and evidence file names. The suite page has the
same buttons for the test cases themselves.

Retesting is a new run, not an edit of the old one. Start
`Release 1.4 regression — retest`, record the fixed case there, and the
two runs together show the history.

## Configuration

The API reads these environment variables:

| Variable | Default | What it does |
| --- | --- | --- |
| `PORT` | `3001` | API port |
| `HOST` | `127.0.0.1` | API bind address |
| `CASERRA_DATABASE_URL` | `postgres://caserra:caserra@127.0.0.1:55432/caserra` (the database `docker compose up -d db` starts) | PostgreSQL database |
| `CASERRA_DB_PORT` | `55432` | Compose only: host port of the database |
| `CASERRA_UPLOADS_DIR` | `data/uploads` under the API working directory | Evidence files on disk |
| `CASERRA_AUTOMATION_TIMEOUT_MS` | `600000` (10 minutes) | Automation run timeout |
| `CASERRA_WEB_DIST` | `apps/web/dist` | Built web UI the API serves at `/` when present |
| `CASERRA_SEED` | `1` in Docker, unset from source | Docker only: `0` skips seeding the demo project |
| `CASERRA_ALLOWED_ORIGINS` | `http://localhost:5173,http://127.0.0.1:5173` | Comma-separated browser origins that may call the API cross-origin (the Vite dev server by default). The UI served by the API needs no entry |
| `CASERRA_ALLOWED_HOSTS` | `localhost,127.0.0.1,::1` | Comma-separated host names the API answers to; any other `Host` header gets HTTP 403. Add a name here if you open Caserra under one |

Example: a throwaway database for trying things out.

```sh
docker compose exec db createdb -U caserra caserra_try
export CASERRA_DATABASE_URL=postgres://caserra:caserra@127.0.0.1:55432/caserra_try
npm run seed
npm run dev:api
```

To build instead of running the dev servers:

```sh
npm run build    # API (tsc) and web (tsc + vite build)
npm run test     # API tests (Vitest, against PostgreSQL)
```

After `npm run build`, `npm run start:api` serves the web UI itself at
<http://127.0.0.1:3001> — one process, one port, which is how the
Docker image runs. The web build in `apps/web/dist/` can also be served
by any static file server; if that server is not proxying `/api` to the
API, build with the API address baked in:

```sh
VITE_API_URL=http://127.0.0.1:3001 npm run build -w apps/web
```

## Data, backup, and safety

- All state is in two places: the PostgreSQL database, and files on disk
  (evidence under the uploads directory, automation logs under
  `data/automation-logs/` next to the API working directory). None of it
  is committed to git.
- There is no authentication, no user accounts, and no permissions yet.
  Anyone who can reach the API can read and change everything, and an
  automation run executes Playwright specs from this repository on the
  host machine. Keep `HOST` on `127.0.0.1` (the default) unless you
  fully trust the network, and only run specs you trust.
- To keep other websites open in your browser from using the API, it
  only answers browser requests from its own origin and the origins in
  `CASERRA_ALLOWED_ORIGINS`, and only under the host names in
  `CASERRA_ALLOWED_HOSTS`. See [API](api.md#browser-requests).

### Back up and restore

Back up the database **and** the files together, with Caserra stopped:
the database holds the names of evidence files, the disk holds their
content. With Docker Compose, from the repository root:

```sh
mkdir caserra-backup
docker compose stop caserra
docker compose exec db pg_dump -U caserra -Fc -f /tmp/caserra.dump caserra
docker compose cp db:/tmp/caserra.dump caserra-backup/caserra.dump
docker compose cp caserra:/data caserra-backup/files
docker compose start caserra
```

Use a new, empty folder for each backup. To restore, on the same machine
or on a fresh clone. This **replaces** everything in the Caserra that is
running there:

```sh
docker compose up -d --build
docker compose stop caserra
docker compose cp caserra-backup/caserra.dump db:/tmp/caserra.dump
docker compose exec db pg_restore -U caserra -d caserra --clean --if-exists --exit-on-error /tmp/caserra.dump
docker compose cp caserra-backup/files/. caserra:/data
docker compose run --rm --no-deps --user root --entrypoint chown caserra -R node:node /data
docker compose start caserra
```

Then open a run with evidence and download a file, to see that both
halves came back. From source, use `pg_dump` and `pg_restore` with your
`CASERRA_DATABASE_URL`, and copy `apps/api/data/`.

### Coming from a version with SQLite

Older versions kept everything in one file, `caserra.db`. Caserra does
not import that file and does not change it; the API logs a warning when
it finds one. To keep what is in it, start the old version once more and
export the suites and runs you need as CSV or JSON
([API](api.md#export-to-a-spreadsheet)).

## Troubleshooting

- **"Could not reach PostgreSQL at ..."** The API waited 30 seconds for
  the database and gave up. Start it with `docker compose up -d db`, or
  check `CASERRA_DATABASE_URL`.
- **"PostgreSQL ... refused the login".** The server is up, but the
  user, password or database name in `CASERRA_DATABASE_URL` is wrong.
- **Port 55432 is already in use.** Something else on your machine has
  it. Start Compose with another one, for example
  `CASERRA_DB_PORT=55433 docker compose up --build`; from source, use the
  same port in `CASERRA_DATABASE_URL`.

- **The web UI loads but shows an error / no projects.** The API is
  probably not running. Start `npm run dev:api` and check
  `curl http://127.0.0.1:3001/health`.
- **Port already in use.** Another Caserra (or something else) holds
  3001 or 5173. Stop it, or start the API with `PORT=3002` — note the
  Vite proxy still points at 3001, so prefer freeing the port for the
  dev setup.
- **Seed says it is skipping.** The database already has a project.
  That is expected; use a new database if you want the demo again from
  scratch (see the example under [Configuration](#configuration)).
- **An attachment upload is rejected.** One file per upload, non-empty,
  at most 10 MiB. Larger files return HTTP 413.
- **The API answers HTTP 403 "Host ... is not allowed".** You opened
  Caserra under a host name other than `localhost` or `127.0.0.1`. Add
  that name to `CASERRA_ALLOWED_HOSTS` (and, for a separate UI origin,
  to `CASERRA_ALLOWED_ORIGINS`).
- **Run automation is disabled.** No case in the suite is linked to a
  Playwright spec and title yet, and no spec under
  `apps/automation/specs/` is tagged with one of the suite's case IDs
  (for example `@CAS-12`). See [Automation](automation.md).
