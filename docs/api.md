# API

The Caserra API is a small JSON HTTP API (Fastify + PostgreSQL). The web UI
uses exactly these endpoints, so anything you can do in the UI you can
script. There is no authentication yet and the API binds to
`127.0.0.1:3001` by default — keep it local.

Base URL in the examples:

```sh
BASE=http://127.0.0.1:3001
curl $BASE/health
# {"ok":true}
```

Errors return a JSON body with one field, for example
`{"error":"Project not found"}` with HTTP 404, or
`{"error":"Field 'name' is required"}` with HTTP 400. The examples below
use [`jq`](https://jqlang.org/) to pull ids out of responses; without
`jq`, copy the `id` values by hand.

### Browser requests

Because there is no authentication yet, the API refuses requests a
hostile web page could send from the tester's browser:

- CORS headers are only sent to origins in `CASERRA_ALLOWED_ORIGINS`
  (default `http://localhost:5173,http://127.0.0.1:5173`, the Vite dev
  server). The UI served by the API itself is same-origin and needs none.
- `POST`, `PUT`, `PATCH` and `DELETE` requests that carry an `Origin`
  header from any other site get HTTP 403.
- Every request must use an allowed host name in its `Host` header
  (`CASERRA_ALLOWED_HOSTS`, default `localhost,127.0.0.1,::1`), which
  blocks DNS rebinding. Opening Caserra under any other name returns
  HTTP 403 until you add that name.

Scripts and CI jobs (curl, fetch from Node) send no `Origin` header and
are not affected.

## Worked example: project to completed run

This is the API version of the worked example in
[Getting started](getting-started.md). Start the API first
(`npm run dev:api`); seeding is not required.

### Create a project and a suite

`name` is required; `description` and `key` are optional. The `key`
starts every test case ID in the project (`ACME` gives `ACME-1`,
`ACME-2`, ...): 2 to 10 letters or digits, starting with a letter, sent
in any case and stored in upper case. Leave it out and the API makes one
from the name (`Acme Shop` gives `AS`; a key already in use gets a
number, `AS2`). A key used by another project returns HTTP 409. The key
cannot be changed after the project is created.

```sh
PROJECT_ID=$(curl -s -X POST $BASE/api/projects \
  -H 'content-type: application/json' \
  -d '{"name":"Acme Shop","key":"ACME","description":"Small shop tested by a small QA team."}' \
  | jq -r .id)

SUITE_ID=$(curl -s -X POST $BASE/api/projects/$PROJECT_ID/suites \
  -H 'content-type: application/json' \
  -d '{"name":"Checkout regression","description":"Run before each release."}' \
  | jq -r .id)

echo "project $PROJECT_ID, suite $SUITE_ID"
```

### Add test cases

Only `title` is required. `priority` is `low`, `medium` (the default),
or `high`; `steps` is an array of strings; `requirement_link` is free
text (a ticket key or a URL). Leave `automation_spec` and
`automation_title` empty for a manual-only case — see
[Automation](automation.md) for the linked pair.

```sh
CASE_ID=$(curl -s -X POST $BASE/api/suites/$SUITE_ID/cases \
  -H 'content-type: application/json' \
  -d '{
    "title": "Guest checkout with a valid card",
    "description": "A guest buys one item without creating an account.",
    "priority": "high",
    "preconditions": "A product is in stock; guest checkout is enabled.",
    "steps": [
      "Open the product page",
      "Add it to the cart",
      "Check out as guest",
      "Pay with a valid test card"
    ],
    "expected_result": "The order confirmation page shows an order number.",
    "requirement_link": "SHOP-214"
  }' | jq -r .id)

curl -s $BASE/api/suites/$SUITE_ID/cases | jq -r '.[] | "\(.case_key) \(.title)"'
# ACME-1 Guest checkout with a valid card
```

### Case IDs

Every case gets a readable ID, `case_key`, when it is created: the
project key and the next number in that project, counted across all of
its suites (`ACME-1`, `ACME-2`, ...). The ID never changes: editing,
reordering, moving the case (even to another project's suite) and
deleting it keep it, and a number is never handed out twice. Use it in
tickets, sheets and test titles. The numeric `id` stays the internal key
that the other endpoints take.

Look a case up by its ID with `GET /api/cases/by-key/:key` (letter case
does not matter; a deleted case returns HTTP 404):

```sh
curl -s $BASE/api/cases/by-key/acme-1 | jq '{id, case_key, title}'
```

Edit a case with `PATCH /api/cases/:id` (send only the fields to
change), reorder it inside its suite with
`POST /api/cases/:id/reorder` and `{"direction":"up"}` or `"down"`, move
it to another suite with `POST /api/cases/:id/move` and
`{"suite_id": <id>}`, and delete it with `DELETE /api/cases/:id`
(HTTP 204). Deleting archives the case: it leaves its suite and is not
in new runs, but past runs keep their copy of it, its results and its
evidence. Every edit raises the case's `version`.

### Start a run and record results

```sh
RUN_ID=$(curl -s -X POST $BASE/api/suites/$SUITE_ID/runs \
  -H 'content-type: application/json' \
  -d '{"name":"Release 1.4 regression"}' | jq -r .id)
```

The run name is optional; without one the API names it `Run <date>`.
Record one result per case. `status` is `passed`, `failed`, `blocked`,
or `skipped`, and the case must be part of the run, meaning it was in
the suite when the run started. Name the case with `test_case_id` (its
numeric id) or `case_key` (its readable ID, for example `"ACME-1"`);
sending both for different cases returns HTTP 400:

```sh
RESULT_ID=$(curl -s -X POST $BASE/api/runs/$RUN_ID/results \
  -H 'content-type: application/json' \
  -d "{\"test_case_id\": $CASE_ID, \"status\": \"failed\",
       \"note\": \"Confirmation page showed no order number on build 1.4.2.\"}" \
  | jq -r .id)
```

The same result, named by case ID:

```sh
curl -s -X POST $BASE/api/runs/$RUN_ID/results \
  -H 'content-type: application/json' \
  -d '{"case_key": "ACME-1", "status": "failed"}'
```

Recording is an upsert keyed by run and case: posting again for the same
pair replaces the status instead of duplicating the result. `note` is
optional: send it to replace the note, leave it out to keep the note
already saved on the result.
That is also how the automation runner writes its results.

### Attach evidence

One file per request, non-empty, at most 10 MiB / 10,485,760 bytes
(larger files return HTTP 413). Evidence can be added or deleted only
while the run is in progress. The file is stored on disk under a server-generated name; the
response carries metadata only.

```sh
echo "Order confirmation screenshot placeholder" > /tmp/caserra-evidence.txt

curl -s -X POST -F "file=@/tmp/caserra-evidence.txt" \
  $BASE/api/results/$RESULT_ID/attachments | jq .

curl -s $BASE/api/results/$RESULT_ID/attachments | jq '.[].filename'
# "caserra-evidence.txt"
```

Download with `GET /api/attachments/:id/download` and delete with
`DELETE /api/attachments/:id` (HTTP 204, removes the row and the file).

### Read the summary and complete the run

```sh
curl -s $BASE/api/runs/$RUN_ID | jq .summary
# {"total":1,"passed":0,"failed":1,"blocked":0,"skipped":0,"untested":0}
```

`GET /api/runs/:id` returns the run, its `cases` (the run's own copy of
each case as it was when the run started, with `test_case_id`,
`case_key` and `case_version`), its `summary` (total cases in the
run, and passed / failed / blocked / skipped / untested counts), and
its `results`, each with an `attachment_count`.

Complete the run when you are done recording:

```sh
curl -s -X PATCH $BASE/api/runs/$RUN_ID \
  -H 'content-type: application/json' \
  -d '{"status":"completed"}' | jq '{id, name, status, completed_at}'
```

`completed` is the only status this endpoint accepts. A completed run
is a read-only record enforced by the API: further result posts,
evidence uploads, and evidence deletes return HTTP 409, downloads stay
available, and repeating completion keeps the first `completed_at`.
Start a new run for a retest. Starting a run on a suite with no active
cases returns HTTP 400.

## Export to a spreadsheet

Download a suite's test cases or a run's results as CSV (opens in Excel,
Google Sheets and LibreOffice) or JSON. `format` is `csv` (default) or
`json`; anything else returns HTTP 400.

```sh
curl -s -OJ "$BASE/api/suites/$SUITE_ID/cases/export"
# saves caserra-checkout-regression-cases-<date>.csv
curl -s -OJ "$BASE/api/runs/$RUN_ID/export?format=json"
# saves caserra-checkout-regression-run-<id>-<run-name>.json
```

- The case export has one row per active case, in suite order: case ID
  (`ACME-1`), title, description, priority, preconditions, steps
  (numbered, one cell), expected result, requirement, automation spec
  and title, version, last update, and the internal numeric id.
  Archived cases are left out.
- The run export has one row per case in the run's own copy of its
  cases, so it shows the wording the tester saw even if a case changed
  later. Each row starts with the case ID and has the status (`untested`
  when nothing was recorded), the note, the names of its evidence files,
  and the internal numeric id last. The JSON version adds
  the run's summary counts.
- CSV files are UTF-8 with a byte order mark and CRLF line endings. A
  cell that starts with `=`, `+`, `-` or `@` gets a leading `'` so a
  spreadsheet shows it as text instead of running it as a formula; the
  JSON export keeps the text exactly.

## Automation runs

Start a local Playwright run for a suite (the demo suite from
`npm run seed` is suite `1` in a fresh database):

```sh
curl -s -X POST $BASE/api/suites/1/automation-run | jq .
# {"automation_run_id":1,"run_id":3,"status":"in_progress"}  (ids depend on your database)
```

The response is HTTP 202: the run executes in the background. Poll the
automation run until its status is `completed` or `failed`:

```sh
curl -s $BASE/api/automation-runs/1 | jq '{status, error, log_tail}'
```

Execution is scoped to the suite's linked spec files and titles and to
the spec files that tag the suite's case IDs (for example `@CAS-12`); a
suite with no linked case and no tagged spec returns HTTP 400, and
duplicate links return HTTP 409. The response includes the last 50 log
lines as `log_tail`, plus job-level `mapped_count` (cases that got a
result), `missing_count`, `unmatched_count`, `ambiguous_count`,
`unknown_tag_count` (tagged case IDs of the suite's project that are not
in the run), and `evidence_error`. `GET /api/runs/:id` embeds the
owning job as `automation`, and `GET /api/runs/:id/attachments` returns
all evidence metadata for the run in one request. When it
completes, read the results like any other run:
`GET /api/runs/<run_id>`. Only one automation run runs at a time;
starting a second returns HTTP 409 with
`{"error":"An automation run is already in progress"}`.
`GET /api/suites/:id/automation-runs` lists a suite's automation runs,
newest first. `GET /api/suites/:id/automation-scope` shows what a run
would execute right now:

```sh
curl -s $BASE/api/suites/1/automation-scope | jq .
# {"linked":[{"test_case_id":1,"case_key":"CAS-1","automation_spec":"demo.spec.ts",...}],
#  "tagged":[{"file":"checkout.spec.ts","case_keys":["CAS-3"]}],
#  "tagged_case_keys":["CAS-3"]}
```
 [Automation](automation.md) covers linking cases, what
gets recorded, and troubleshooting.

## Endpoint reference

| Method | Path | What it does |
| --- | --- | --- |
| GET | `/health` | Liveness check: `{"ok":true}` |
| GET / POST | `/api/projects` | List / create projects (`name` required, `key` optional) |
| GET | `/api/projects/:id` | One project |
| GET / POST | `/api/projects/:id/suites` | Suites of a project / create one (`name` required) |
| GET | `/api/suites/:id` | One suite |
| GET / POST | `/api/suites/:id/cases` | Cases of a suite, in order / create one (`title` required) |
| GET | `/api/suites/:id/cases/export` | Download the suite's cases: `?format=csv` (default) or `json` |
| GET / PATCH / DELETE | `/api/cases/:id` | One test case |
| GET | `/api/cases/by-key/:key` | One test case by its ID, e.g. `ACME-12` |
| POST | `/api/cases/:id/move` | Move a case: `{"suite_id": <id>}` |
| POST | `/api/cases/:id/reorder` | Reorder in suite: `{"direction":"up"\|"down"}` |
| GET / POST | `/api/suites/:id/runs` | Runs of a suite, newest first / start a run |
| GET / PATCH | `/api/runs/:id` | One run with summary and results / complete it |
| GET | `/api/runs/:id/export` | Download the run's results: `?format=csv` (default) or `json` |
| POST | `/api/runs/:id/results` | Record or update a result (upsert; `test_case_id` or `case_key`) |
| POST | `/api/suites/:id/automation-run` | Start a local Playwright run (202; 409 if one is running) |
| GET | `/api/suites/:id/automation-runs` | Automation runs of a suite, newest first |
| GET | `/api/suites/:id/automation-scope` | Linked cases and spec files tagged with the suite's case IDs |
| GET | `/api/automation-runs/:id` | One automation run with `log_tail` and mapping counts |
| GET | `/api/runs/:id/attachments` | All evidence metadata for a run (batch) |
| GET / POST | `/api/results/:resultId/attachments` | Evidence of one result / upload one file (max 10 MiB) |
| GET | `/api/attachments/:id/download` | Download an evidence file |
| DELETE | `/api/attachments/:id` | Delete an evidence file and its metadata |

Creations return HTTP 201 with the created row (automation runs return
202, deletes 204). Timestamps are `YYYY-MM-DD HH:MM:SS` strings in UTC. A test case's `steps` is returned as a JSON array of strings, even
though it is stored as JSON text.
