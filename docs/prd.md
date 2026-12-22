# Caserra — Product Requirements Document

| | |
| --- | --- |
| Product | Caserra — open-source test case management for small QA teams |
| Status | Living document; describes the shipped product, the v0.1 release bar, and proposed work after v0.1 |
| Version | 1.2 |
| Date | 21 December 2026 |
| Owner | Muhammad Iqbal ([@mumstand](https://github.com/mumstand)) |
| Repository | https://github.com/mumstand/caserra |
| License | MIT |

Version 1.2 (21 December 2026) incorporates the architecture QA
review: per-job Playwright artifacts (ARCH-01), setup failures cannot
wedge the runner (ARCH-03), job-level mapping counts and evidence
completeness (ARCH-04/05), schema constraints matching the data model
(ARCH-06), and batch evidence loading (ARCH-07). Version 1.1
incorporates the senior QA review of
v1.0: completed runs are now locked at the API (FIND-01), automation
links are validated and unique per suite (FIND-02/03), stale-run
recovery closes the linked run (FIND-04), and automation execution is
scoped to the selected suite (FR-24 shipped). The review's verdict —
delay the public v0.1 release until those findings closed — is recorded
in the exit criteria below.

Requirements carry a status so this document never promises more than the
code does:

- **Shipped** — implemented on `main` and covered by tests or verified live.
- **Required for v0.1** — must be true before the v0.1 release is announced.
- **Proposed** — wanted, not yet committed to a release.

## 1. Summary

Caserra is a local, self-hosted test case management tool for one small QA
team. It holds together the three things such a team juggles every day —
test case authoring, execution runs with pass/fail tracking, and linking
results back to requirements and automation — in one small tool that runs
on a laptop or in one Docker container, with no account, no cloud, and no
per-seat pricing.

Its distinguishing choice: automation is executed **inside** Caserra.
A manual test case links to a Playwright test (spec file + test title),
and pressing **Run automation** in a suite runs those tests through a
local runner and records the results on the matching cases, in a normal
run, next to the manual runs. The manual case and its automated twin are
the same case, not two records in two tools.

## 2. Problem

Small QA teams — often one to five testers inside a larger engineering
org — typically keep test cases scattered across Jira tickets, a heavy
test management suite (Squash TM, TestRail, Xray), spreadsheets, and a
Playwright repository. The result:

1. **No single place answers "what did we test for this release?"**
   Cases live in one tool, manual results in another, automation results
   in CI logs. Reconstructing coverage for a release is manual archaeology.
2. **Enterprise tools are heavy for a small team.** Licensing cost,
   admin overhead, and workflow ceremony designed for hundreds of testers
   slow down a team of three.
3. **Automation is disconnected from the cases it implements.** A
   Playwright test passes in CI, but the test case it covers still shows
   as untested in the management tool unless someone updates it by hand.
4. **Evidence gets lost.** Screenshots and logs behind a failed result
   end up in chat threads instead of attached to the result they prove.

Caserra is built from exactly this daily reality: cases scattered across
Jira tickets, Squash suites, and Playwright repos, with no simple tool
holding them together.

## 3. Goals and non-goals

### Goals

- **G1.** A small team can author, organise, and maintain its test cases
  in one place, linked to the requirements they cover.
- **G2.** A tester can execute a suite manually and record pass / fail /
  blocked / skipped per case, with notes and evidence, and read a run
  summary that states what is still untested.
- **G3.** Linked Playwright tests run from inside Caserra and land as
  results on their cases, so manual and automated execution share one
  run history per suite.
- **G4.** Setup is one command (Docker) or a short source quickstart,
  data stays on the team's own machine, and the whole tool is scriptable
  through a small JSON API.
- **G5.** The project is a credible open-source artifact: documented with
  worked examples, tested, MIT-licensed, and easy to contribute to.

### Non-goals (v0.1)

- Multi-team permissions, roles, or user accounts.
- A hosted cloud offering.
- Replacing Jira or any issue tracker; Caserra links to requirements, it
  does not manage them.
- AI-generated test cases. That may come later as an optional helper,
  never as a replacement for a tester reading the case.
- Test execution for frameworks other than Playwright, or remote/distributed
  execution. The runner is local-first.

## 4. Users

### Primary: the tester / SDET on a small team

Writes and maintains cases, runs regression suites before releases,
automates the stable ones with Playwright, and must show what was tested.
Needs speed and low ceremony; will abandon a tool that makes recording a
result slower than a spreadsheet.

### Secondary: the QA lead or engineering manager

Reads run summaries to judge release readiness: what passed, what
failed, what is blocked, what was never run. Needs the summary to be
trustworthy — a completed run must not change after the fact.

### Secondary: the open-source evaluator / contributor

Finds the repo, runs the demo in minutes, reads the docs, and decides
whether to adopt or contribute. Needs a working demo, honest scope, and
a codebase a newcomer can read in an afternoon.

### Explicitly not the user (yet)

Large QA organisations needing role-based access, audit trails, SSO, or
multi-project governance. Serving them is out of scope until the small-team
core is proven.

## 5. Product principles

1. **Local first.** The default deployment is one machine, loopback only.
   Data never leaves the team unless they choose to move it.
2. **Honest scope.** Docs and UI claim only what the code does. Deferred
   features are labelled deferred.
3. **One case, one history.** A case's manual and automated results are
   records of the same case in the same suite run list.
4. **A completed run is a record.** Past runs keep their own copy of each
   case as it was when the run started; later edits, moves, or deletes
   never rewrite history.
5. **Small and readable.** TypeScript throughout, PostgreSQL storage, no
   native modules to compile, a codebase that fits in one head.
6. **Scriptable.** Everything the UI does goes through the public JSON
   API, so teams can automate around Caserra instead of clicking.

## 6. Scope by milestone

| Milestone | Scope | Status |
| --- | --- | --- |
| M1 | Skeleton, data model, seed demo | ✅ Shipped |
| M2 | Test case authoring (edit, requirement link, move, reorder) | ✅ Shipped |
| M3 | Execution runs, notes, evidence attachments | ✅ Shipped |
| M4 | Automation execution in Caserra via local Playwright runner | ✅ Shipped |
| M5 | Docs with worked examples, Docker image, v0.1 release notes, public demo | 🔄 In progress — docs and Docker shipped; release notes and public demo remain |

## 7. Functional requirements

### 7.1 Projects and suites

- **FR-1 (Shipped).** A user can create a project with a name (required)
  and description, and list and open projects.
- **FR-2 (Shipped).** A user can create suites inside a project and open
  a suite to see its cases and runs.
- **FR-3 (Proposed).** Rename/delete for projects and suites from the UI,
  with a guard against deleting a suite that has completed runs.

### 7.2 Test case authoring

- **FR-4 (Shipped).** A case has title (required), description, priority
  (`low` / `medium` / `high`), preconditions, steps (one per line in the
  UI, an array in the API), expected result, and a requirement link.
- **FR-5 (Shipped).** The requirement link is free text: a ticket key
  such as `SHOP-214` renders as text; an `http(s)://` value renders as a
  clickable link.
- **FR-6 (Shipped).** Cases can be edited, reordered within a suite
  (up/down), and moved to another suite in the same project. List order
  is explicit and stable.
- **FR-7 (Shipped).** Deleting a case archives it: it disappears from the
  suite, but its results and evidence remain in every run that used it.
- **FR-35 (Shipped).** Every case has a readable ID made of its project's
  key and a per-project number (`CHK-12`). It is assigned at creation,
  never changes (edit, reorder, move, archive) and is never reused; the
  project key is set or derived from the name when the project is
  created and is fixed afterwards. The ID shows on the suite and run
  pages, leads both exports, can be looked up
  (`GET /api/cases/by-key/:key`) and can name the case when recording a
  result. Existing data gets IDs on upgrade (migration 007).
- **FR-8 (Proposed).** CSV import of cases from a spreadsheet, with a
  preview and per-row error report. Deferred beyond v0.1.
- **FR-9 (Proposed).** Search/filter cases by text, priority, and
  requirement link within a project.

### 7.3 Execution runs and results

- **FR-10 (Shipped).** A user can start a named run for a suite. A run
  snapshots each case as it was at start; later case edits, moves, or
  deletes do not change the run.
- **FR-11 (Shipped).** Per case in a run, a tester records `passed`,
  `failed`, `blocked`, or `skipped`, with an optional note. Recording is
  an upsert per run+case; changing the status alone keeps the saved note,
  and the note can be edited and saved on its own.
- **FR-12 (Shipped).** A run shows a summary: total, passed, failed,
  blocked, skipped, untested. Untested is always visible — silence is
  not a pass.
- **FR-13 (Shipped).** A run can be completed, after which it is a
  read-only record enforced by the API, not just the UI: result, note,
  and evidence changes return HTTP 409, downloads stay available, and
  repeating completion keeps the first `completed_at`. Completing with
  untested cases asks for confirmation showing the untested count.
  Retesting is a new run. A suite with no active cases cannot start a
  run (HTTP 400).

  Acceptance criteria (QA review §6.1): completing records the time
  once; a completed run rejects result/note changes (409, summary
  unchanged), evidence upload (409, nothing stored), and evidence
  deletion (409, file still downloadable); master-case edits, moves,
  and archives never change the snapshot, results, or evidence; a
  retest is a new run with a different id.
- **FR-14 (Shipped).** Manual and automation runs appear side by side in
  the suite's run list, newest first.
- **FR-15 (Proposed).** A per-case history view: every result a case has
  received across runs, manual and automated. Deferred beyond v0.1.
- **FR-16 (Proposed, in progress on a branch).** Export suite cases and
  run results as CSV or JSON for reporting outside Caserra.

### 7.4 Evidence

- **FR-17 (Shipped).** A result can carry evidence attachments
  (screenshots, logs, text): one file per upload, non-empty, at most
  10 MiB (10,485,760 bytes), stored on disk under a server-generated
  name; the database holds only metadata. Attachments can be listed,
  downloaded, and deleted while the run is in progress; deleting one
  removes the row and the file. On a completed run they are read-only
  (FR-13).
- **FR-18 (Shipped).** Automation runs attach their own evidence:
  Playwright stdout log and JSON report, plus failure screenshots on
  their failed results.

### 7.5 Automation execution

- **FR-19 (Shipped).** A case links to automation with two fields:
  spec path relative to `apps/automation/specs/` (subfolders allowed,
  so same-named files stay distinguishable) and exact test title. Both
  fields are set together or both empty (manual case); a half-complete
  link is rejected with HTTP 400 on create and edit. The pair is unique
  among active cases in a suite — duplicates are rejected with HTTP 409
  on create, edit, and move — so mapping never depends on case order.
  Legacy duplicates are never auto-mapped; the run log reports them as
  ambiguous. Matching is exact on the pair.
- **FR-20 (Shipped).** **Run automation** in a suite executes only the
  spec files and test titles linked from that suite (FR-24) through a
  local Playwright runner and records each matched result
  (`passed` / `failed` / `skipped`; timeouts and interruptions record as
  `failed` with the first error line as the note) in a new completed run.
- **FR-21 (Shipped).** Unlinked cases stay untested in an automation run;
  unmatched Playwright tests are logged, never recorded as results;
  linked cases with no matching test stay untested and are counted in
  the run log.
- **FR-22 (Shipped).** Only one automation run executes at a time;
  starting a second returns HTTP 409. Runs have a configurable timeout
  (default 10 minutes). A missing Playwright/browser or a linked spec
  file that does not exist marks the run `failed` with an actionable
  message instead of crashing the API, and nothing executes. A suite
  with no linked cases cannot start an automation run (HTTP 400).
  While a job owns a run, manual result/evidence writes to that run
  return HTTP 409 so the runner cannot overwrite them.
- **FR-23 (Shipped).** The client can never choose a spec path or
  command; the API accepts a suite id only and runs specs from the
  repository's automation folder.
- **FR-24 (Shipped).** Automation execution is scoped to the selected
  suite: only spec files linked from its cases run, filtered to the
  linked titles, and the scope is written to the run log and shown in
  the UI before starting. Known limitation: title filtering uses
  Playwright's `--grep` regex over full titles, so a linked title that
  is a substring of another test in the same file can also execute that
  test; its result is reported unmatched, never recorded on a case.
- **FR-24a (Shipped).** A Playwright test can reach a case through a
  case ID tag (`@CAS-12` in the title, a describe title, or the `tag`
  option) instead of, or as well as, the spec + title link. A test with
  several case ID tags records on each case; several tests on one case
  combine into one result (any failure fails it). Tags with the suite's
  project key that name no case of the run record nothing and are
  counted and logged (`unknown_tag_count`); other projects' keys and
  non-ID tags are ignored. Spec files that tag the suite's case IDs are
  added to the run's scope by a text scan.
- **FR-25 (Proposed).** Import results from an external CI Playwright run
  for teams whose automation cannot run locally. Local execution stays
  the primary path.

### 7.6 API and scripting

- **FR-26 (Shipped).** A JSON HTTP API covers everything the UI does:
  projects, suites, cases (including move/reorder), runs, results,
  attachments, and automation runs. Creations return 201 (automation
  start 202, deletes 204); errors return `{ "error": "..." }` with
  400/403/404/409/413 as appropriate.
- **FR-27 (Shipped).** A health endpoint (`GET /health`) supports
  container and uptime checks.

### 7.7 Deployment and data

- **FR-28 (Shipped).** One-command Docker setup (`docker compose up
  --build`): Caserra plus PostgreSQL, API and web UI on one port, Chromium
  included, demo seeded on first start (`CASERRA_SEED=0` for empty),
  data in named volumes, ports published on loopback by default,
  non-root user, healthcheck.
- **FR-29 (Shipped).** From-source setup with Node.js 22+: install, seed,
  run API and web dev servers; production build served by the API
  process itself.
- **FR-30 (Shipped).** All state stays on the team's machine: one
  PostgreSQL database, evidence uploads, automation logs. Backup and
  restore of database and uploads together is documented.
- **FR-31 (Required for v0.1).** The CI workflow is active on the
  repository (tests plus multi-arch image build) and the published
  GHCR image is pullable by the public, so a Compose file can use it
  without a clone.
  Today CI runs the tests against PostgreSQL, builds the image, and starts
  it with Compose; publishing the image is still to be added.
- **FR-32 (Required for v0.1).** v0.1 release notes and a public demo
  project a new user can click through without installing anything, or
  an explicit decision to ship v0.1 without a hosted demo.

### 7.8 Documentation and demo

- **FR-33 (Shipped).** Documentation with worked examples: getting
  started (Docker and source), automation guide, API guide with
  copy-paste `curl` examples that are verified against the running code.
- **FR-34 (Shipped).** Seed demo: one project, one smoke suite, four
  cases (two automation-linked), one completed run with a realistic
  mixed summary.

## 8. Key user flows

1. **First run (evaluator).** `docker compose up --build` → open
   `127.0.0.1:3001` → tour Caserra Demo → Smoke suite → Smoke run #1 →
   press **Run automation** → see 2 passed / 2 untested with log and
   report evidence. Target: under five minutes from clone to that run.
2. **Author a suite (tester).** Create project → create suite → add
   cases with steps, expected results, and requirement links → reorder.
3. **Release regression (tester + lead).** Start a named run → record a
   result and note per case, attach evidence to failures → complete the
   run → lead reads the summary; untested count is explicit.
4. **Automate a case (SDET).** Write a Playwright spec → verify it
   standalone → set the case's spec + title → run automation from the
   suite → result and evidence land on the case.
5. **Script around Caserra (SDET/CI).** Create cases or record results
   through the API with `curl`; start an automation run and poll it.

## 9. Data model

PostgreSQL, migrations applied once and tracked in `schema_migrations`:

- `projects` — id, name, description, timestamps.
- `suites` — belongs to a project.
- `test_cases` — belongs to a suite; title, description, priority,
  preconditions, steps (JSON array), expected result, requirement link,
  automation spec/title, explicit sort order; archived on delete.
- `runs` — belongs to a suite; name, status
  (`in_progress` / `completed`), timestamps; owns a snapshot copy of
  each case as it was at run start.
- `results` — one per run+case (unique), status
  (`passed` / `failed` / `blocked` / `skipped`), note.
- `attachments` — metadata for evidence files on a result; bytes on disk.
- `automation_runs` — suite, the run it created, status
  (`in_progress` / `completed` / `failed`), error, timestamps.

## 10. Non-functional requirements

### Security

- **NFR-1 (Shipped).** No authentication in v0.1, compensated by local
  defaults: API binds `127.0.0.1`, Docker publishes loopback only, and
  docs warn against wider exposure in plain language.
- **NFR-2 (Shipped).** Browser-request hardening: CORS only for allowed
  origins (`CASERRA_ALLOWED_ORIGINS`), cross-origin write requests from
  other sites get 403, and the `Host` header must be allow-listed
  (`CASERRA_ALLOWED_HOSTS`) to block DNS rebinding. Non-browser clients
  (curl, CI) are unaffected.
- **NFR-3 (Shipped).** Uploads cannot choose their storage path;
  attachment size is capped; static file serving cannot escape the web
  build directory; automation specs come only from the repo folder.
- **NFR-4 (Proposed).** Optional single-team authentication (one shared
  login or per-user accounts) before any networked deployment is
  recommended. This gates every "share it with the team on a server"
  story.

### Reliability and data integrity

- **NFR-5 (Shipped).** Completed runs are immutable records: case
  snapshots, archived deletes, and API-enforced read-only results,
  notes, evidence, and completion time (FR-13). Result recording is
  idempotent per run+case while the run is in progress.
- **NFR-6 (Shipped).** A restart mid-automation-run marks the stale job
  `failed` and closes its run on next start, atomically and
  idempotently, instead of wedging the runner or leaving a run
  "in progress" forever.
- **NFR-7 (Shipped).** Migrations run once, in order, on boot; seed is
  idempotent and never overwrites existing data.

### Performance (proposed targets, not yet measured)

- **NFR-8.** Suite and run pages render in under a second with
  1,000 cases in a suite and 500 runs, on a typical laptop.
- **NFR-9.** The Docker image starts and answers `/health` within
  10 seconds on a typical laptop, excluding image pull/build.

### Usability and accessibility

- **NFR-10 (Shipped, basic).** The UI is a single-page app with plain
  labels; every destructive action confirms; error messages say what
  failed and what to do next.
- **NFR-11 (Proposed).** Keyboard operability and screen-reader labels
  audited before v1.0; dark mode only if it does not complicate the
  codebase.

### Compatibility

- **NFR-12 (Shipped).** Node.js 22+ from source; Docker image for
  `linux/amd64` and `linux/arm64` (multi-arch build defined in CI,
  pending FR-31 verification). Modern evergreen browsers.

### Quality

- **NFR-13 (Shipped).** API behaviour is covered by Vitest suites
  (summary, authoring, attachments, automation mapping, static serving,
  runs/snapshots, browser-request security, QA-review regressions —
  67 tests at the time of writing). Docs examples are re-run against
  the code before release.
- **NFR-14 (Proposed).** A Playwright end-to-end suite for Caserra's own
  UI, run in CI. Today only a smoke spec exists, inside the demo specs.

## 11. Success metrics

Caserra is pre-v0.1 with no usage baseline, so these are definitions to
measure after release, not claims:

- **Activation:** a new user reaches a completed demo automation run
  within five minutes of cloning or pulling the image.
- **Adoption signals:** GitHub stars/forks, GHCR pulls, issues and PRs
  from outside the owner, and at least one team other than the author's
  running it for a real release.
- **Trust signals:** zero known data-loss bugs; completed-run integrity
  holds under case edits/deletes; security reports answered promptly.
- **Author's own use:** Caserra used for at least one real regression
  cycle, with the gaps found filed as issues.

Run-report definitions (denominators are the run snapshot; show N/A
when a denominator is zero, and always show untested next to pass
rate): progress = recorded / total; execution coverage =
(passed + failed) / total; pass rate = passed / (passed + failed);
blocked and untested rates use total.

## 12. Release plan

### v0.1 exit criteria

- [x] M1–M4 shipped and verified live.
- [x] Documentation with worked examples.
- [x] Docker image and compose setup in the repo.
- [x] QA review findings FIND-01 to FIND-04 closed with regression
      tests; automation execution scoped per suite (FR-24).
- [x] Architecture review findings ARCH-01 to ARCH-07 closed with
      regression tests (per-job artifacts, job-level status, schema
      constraints, batch evidence loading).
- [ ] CI workflow active; image built by a real Docker daemon in CI;
      GHCR package public and pull verified (FR-31).
- [ ] Decision on merging the CSV/JSON export branch (FR-16).
- [ ] v0.1 release notes written from this PRD and the roadmap.
- [ ] Public demo project live, or an explicit decision to skip a
      hosted demo for v0.1 (FR-32).
- [ ] Fresh-clone smoke test: Docker path and source path both reach
      the demo automation run by following only the docs.

### After v0.1 (proposed order)

1. Authentication for small-team server use (NFR-4) — unlocks sharing.
2. Per-case history view (FR-15) and case search/filter (FR-9).
3. CSV import (FR-8) to ease migration from spreadsheets/Squash exports.
4. Caserra's own Playwright e2e suite in CI (NFR-14).
5. External CI result import (FR-25) if users ask for it.

## 13. Risks and mitigations

| Risk | Impact | Mitigation |
| --- | --- | --- |
| No auth + automation execution = remote code execution if exposed | Severe for anyone who publishes the port | Loopback defaults everywhere, browser-request hardening, explicit warnings; auth is the first post-v0.1 item |
| Image not yet built by a real Docker daemon | The one-command promise could fail on first real use | FR-31 is a v0.1 exit criterion; stages simulated locally until CI verifies |
| Playwright/Chromium makes the image large | Slow first pull | Accepted deliberately: automation working out of the box is the differentiator; document the size honestly once measured in CI |
| Scope creep toward enterprise test management | Loses the small-team simplicity that is the point | Non-goals in §3; every feature must serve one small team first |
| Single maintainer | Bus factor, slow responses | Small readable codebase, CONTRIBUTING guide, issues labelled for newcomers |
| PostgreSQL is a second service to run | Harder first install than a single file | Compose starts and connects it; clear messages when it is unreachable |

## 14. Open questions

1. **Authentication shape:** single shared password, per-user accounts,
   or reverse-proxy auth documented as the answer? Needed before any
   networked recommendation.
2. **Export branch:** merge CSV/JSON export into v0.1 or hold for v0.2?
3. **Public demo:** host a read-only demo, or is the seeded Docker demo
   enough for v0.1?
4. **CSV import format:** match Squash/TestRail exports, or define a
   simple Caserra format and document the mapping?
5. ~~Automation scope~~ — decided 21 December 2026: execution is
   scoped per suite (FR-24 shipped).

## 15. Out of scope

Authentication and multi-user permissions (v0.1), hosted cloud offering,
AI-generated test cases, non-Playwright runners, distributed execution,
requirement/issue management, and enterprise reporting. See §3 and the
[roadmap](roadmap.md).

## Appendix

- [Getting started](getting-started.md) — Docker and source setup,
  worked example, configuration, backup, troubleshooting.
- [Automation](automation.md) — linking cases to Playwright tests,
  runner behaviour, Docker specs, safety.
- [API](api.md) — endpoint reference and verified `curl` examples.
- [Roadmap](roadmap.md) — milestones M1–M5 and out-of-scope list.

### Glossary

- **Case** — one test case in a suite.
- **Run** — one execution of a suite, manual or automated, with a result
  per case and a summary.
- **Result** — the recorded outcome of one case in one run, with note
  and evidence.
- **Evidence** — files attached to a result proving what happened.
- **Linked case** — a case whose automation spec + title point at a
  Playwright test the runner can execute.
