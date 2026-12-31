# Automation

Caserra runs Playwright tests directly from a suite through a local
runner. A manual case and its automated twin are the same test case: a
Playwright test reaches the case either through the case's link fields
or through a tag with the case ID (`@CAS-12`), and each automation run
records the result on that case in a normal run, next to your manual
runs.

## Tag a test with its case ID

Every case has an ID such as `CAS-12` (project key + number). Put that
ID on the Playwright test as a tag, in the title or in the `tag` option:

```ts
import { expect, test } from "@playwright/test";

test("guest checkout shows an order number @CAS-12", async ({ page }) => {
  // …
});

test("refund reaches the card", { tag: ["@CAS-13", "@smoke"] }, async ({ page }) => {
  // …
});

test.describe("cart @CAS-14", () => {
  // every test in here records on CAS-14
});
```

Nothing has to be set on the case in Caserra. The rules:

| Situation | What happens |
| --- | --- |
| One tag, the case is in the run | The test's result is recorded on that case. |
| Several case ID tags on one test | The result is recorded on every one of those cases. |
| Several tests reach one case (a describe tag, the same tag twice, or several Playwright projects) | The case gets one result: `failed` if any of them failed, else `passed` if any passed, else `skipped`. The note lists each failed test. |
| No case ID tag | The test falls back to the spec + title link below; with no link it is unmatched and only counted in the log. |
| Tag and link both name a case | It is recorded on both; when they name the same case, once. |
| Tag with the suite's project key that is not a case of this run (typo, archived case, case of another suite) | Nothing is recorded for that ID. When the test runs anyway (it also has a valid tag or a link), the run page shows a warning and the log names the ID and the test. A test whose only tag is such an ID is not selected, so it does not run at all. |
| Tag with another project's key, or a tag like `@smoke` | Ignored. |

Tags ignore letter case (`@cas-12` works), and `@CAS-1` never matches a
test tagged `@CAS-12`. A case moved from another project keeps its old
ID, and a tag with that ID still finds it.

To decide which files to load, the runner reads the spec files under
`apps/automation/specs/` as text and picks the ones that contain one of
the suite's case IDs as an `@` tag. A tag built at run time (for
example in a template string) is not seen by that scan, so its file
only runs if a case also links it.

## Link a case to a spec and title

A test case can also link to its automation with two fields, both
required:

| Field | Example | Meaning |
| --- | --- | --- |
| Automation spec | `demo.spec.ts` | Spec file name inside `apps/automation/specs/` |
| Automation test title | `demo page has the expected title` | The exact `test("…")` title in that spec |

Matching is exact on the pair (spec file + test title). A case with
either field empty and no tagged test is manual-only: it stays untested
in the automation run. A linked case whose test does not appear
in the Playwright report also stays untested, and a Playwright test with
no linked case is never recorded as a result — both are noted in the
run log instead.

Only specs inside `apps/automation/specs/` are ever executed. The API
accepts a suite id only; a client can never choose a spec path or a
command.

## Worked example: the demo suite

The seed data already links the first two demo cases to
`apps/automation/specs/demo.spec.ts`, whose two tests run against a
local fixture page, so the demo needs no network.

1. Install once, from the repository root: `npm install`, then install
   the browser inside the automation app:

   ```sh
   cd apps/automation
   npx playwright install chromium
   cd ../..
   ```

2. Seed and start the API and web UI as in
   [Getting started](getting-started.md).
3. Open **Caserra Demo → Smoke suite** and click **Run automation**.
   The button is enabled because two cases are linked.
4. The suite page shows the automation status while it runs. When it
   completes, a new run named `Automation run <date time>` appears
   under **Runs**.
5. Open that run. The two linked cases are `passed`; the two
   manual-only cases are untested, so the summary reads total 4,
   passed 2, untested 2. The first result carries two evidence files:
   `playwright-stdout.log` and `playwright-report.json`.

You can also run the same thing through the API; see the automation
section of [API](api.md).

## Add your own Playwright test

1. Write a spec in `apps/automation/specs/`, for example
   `checkout.spec.ts`:

   ```ts
   import { expect, test } from "@playwright/test";

   test("guest checkout shows an order number", async ({ page }) => {
     await page.goto(process.env.SHOP_URL ?? "http://127.0.0.1:8080");
     // …drive the checkout flow…
     await expect(page.getByText(/order #/i)).toBeVisible();
   });
   ```

2. Check it passes on its own first:

   ```sh
   cd apps/automation
   npx playwright test specs/checkout.spec.ts
   ```

3. Tag the test with the case ID shown in Caserra, for example
   `test("guest checkout shows an order number @CAS-12", …)`. Or, in
   Caserra, edit the matching test case and set **Automation spec**
   to `checkout.spec.ts` and **Automation test title** to
   `guest checkout shows an order number` — character for character,
   including case.
4. Click **Run automation** in the suite and open the resulting run.

Execution is scoped to the suite: an automation run executes only the
spec files linked from the suite's cases or tagged with their case IDs,
filtered to the linked test titles and the tagged IDs, and the scope is
shown in the UI and written to the run log. Specs belonging to another
suite do not execute. One limitation: title filtering uses Playwright's
`--grep` regex over full titles, so a linked title that is a substring
of another test in a loaded file can also execute that test; its result
is reported unmatched, never recorded on a case. Link rules: spec and title are set together or both empty, the
pair is unique per suite (duplicates return HTTP 409), and the spec is
a path relative to `apps/automation/specs/` — subfolders are allowed,
so `auth/login.spec.ts` and `checkout/login.spec.ts` stay distinct.

## What a run records

- A normal run named `Automation run <date time>`, created when you
  press the button and completed when Playwright finishes.
- One result per matched case (by tag or link): `passed`, `failed`, or
  `skipped`, following the Playwright outcome. Anything that is not a pass or a
  skip — a failure, a timeout, an interruption — records as `failed`,
  with the first line of the Playwright error as the result note.
- Evidence attachments:
  - `playwright-stdout.log` on each failed result, or on the first
    result when nothing failed. The log ends with a Caserra line
    counting recorded results, unmatched tests, linked cases with no
    matching test, and tagged case IDs that are not in the run (each
    named on its own line above it).
  - `playwright-report.json` (the raw Playwright JSON report) on the
    first result.
  - Failure screenshots on their failed result, when Playwright
    captured any. The bundled config screenshots only on failure.
- The automation run itself ends `completed` when a report was parsed
  and mapped — even if some tests failed; those failures are results,
  not a runner error. It ends `failed` when Playwright is missing,
  produces no report, times out, or the report cannot be parsed, with
  the reason shown in the UI and returned by the API.

Each job writes its Playwright report and output to its own directory
(`apps/automation/test-results/job-<id>/`), so a job can never inherit
a previous job's results; a job that produces no report of its own
fails with its cases left untested. Mapping counts and evidence
completeness are stored on the job and shown on the run page.

Only one automation run runs at a time, across all suites. Starting a
second one while one is in progress returns HTTP 409 and the UI keeps
polling the first. The timeout is `CASERRA_AUTOMATION_TIMEOUT_MS`
(default 10 minutes). Runner logs also live on disk under
`data/automation-logs/` next to the API working directory.

## Automation in Docker

The Docker image includes Chromium, so the demo suite's automation run
works in the container with no extra setup. To run your own specs,
mount them over the bundled spec folder. Add the second line under
`volumes` of the `caserra` service in `compose.yaml`, then run
`docker compose up -d`:

```yaml
    volumes:
      - caserra-data:/data
      - ./my-specs:/app/apps/automation/specs:ro
```

The same rules apply: only the suite's linked and tagged specs execute,
and results map onto cases by case ID tag or by exact spec path + test
title. Specs
run inside the container, so a spec that tests an app on your host
machine should address it as `host.docker.internal` (on Linux, add
`extra_hosts: ["host.docker.internal:host-gateway"]` to the service), not `127.0.0.1` —
that is the container itself.

## Safety

An automation run executes code from `apps/automation/specs/` on the
machine running the API, with that user's permissions and network
access. There is no sandbox. Only add specs you trust, review spec
changes like code changes, and keep the API on `127.0.0.1` — Caserra has
no authentication yet, so anyone who can reach the API can start a run.

## Troubleshooting

- **“Playwright is not installed …”** — run `npm install` in the
  repository root, then `npx playwright install chromium` inside
  `apps/automation`. The run is marked `failed` with this message
  instead of crashing the API.
- **A linked case stayed untested.** The spec file name or test title
  does not match exactly, or the test did not run (for example it
  skipped itself in a `beforeAll`). Check the
  `playwright-stdout.log` evidence: its last line counts unmatched
  tests and missing linked cases.
- **A tagged test did not record.** Check the tag is the case ID shown
  in Caserra with an `@` in front (`@CAS-12`, not `CAS-12` or
  `#CAS-12`), and that the case is in this suite and not archived. A
  tag with the project's key that names no case of the run shows a
  warning on the run page, and the log names the ID and the test.
- **The run failed with no report.** Playwright exited before writing
  `apps/automation/test-results/job-<id>/report.json` — usually a spec syntax
  error or a missing browser. The error message includes the last log
  lines; reproduce with `npx playwright test` inside
  `apps/automation`.
- **409, a run is already in progress.** Wait for the current run to
  finish. If the API was restarted mid-run, the stale run is marked
  `failed` on the next API start, which unblocks the runner.
- **Tests pass by hand but fail from Caserra.** The runner inherits the
  API process environment (without `CASERRA_DATABASE_URL`), not your
  shell's. Export variables such as
  `SHOP_URL` in the terminal that starts `npm run dev:api`, or give the
  spec a sensible default as in the example above.
