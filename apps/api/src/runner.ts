import { spawn } from "node:child_process";
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  appendFileSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { type Db, type Queries, uniqueViolation } from "./db.js";
import { snapshotRunCases } from "./runCases.js";
import {
  caseIdFromTag,
  caseIdGrep,
  caseIdsInText,
  findTaggedSpecFiles,
  projectKeyOf,
} from "./caseTags.js";
import { MAX_ATTACHMENT_BYTES, storeAttachment } from "./uploads.js";

/**
 * The local Playwright runner (milestone M4).
 *
 * The API only ever runs specs from apps/automation — the endpoint takes a
 * suite id only and accepts no spec path from the client. A run is async:
 * POST /api/suites/:id/automation-run creates the run and returns 202
 * immediately, then the Playwright process runs in the background and its
 * JSON report is parsed into results on the matching cases through the
 * same upsert the manual results endpoint uses. A test reaches a case
 * through the case's spec + title link or through a case ID tag such as
 * `@CAS-12` on the test (see caseTags.ts). Execution is scoped to the
 * suite: only spec files linked from the suite's cases or tagged with
 * their IDs run, filtered to the linked titles and tagged IDs. One run at
 * a time, local
 * machine only, no sandboxing — only run specs from the repo you trust.
 */

/** Where the Playwright specs live. Resolved from this file, so it is
 *  correct both under tsx (src/) and after build (dist/). */
export function automationDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return resolve(here, "..", "..", "automation");
}

/** Every job gets its own artifact directory (ARCH-01): the Playwright
 *  report and test output of one job can never be read as another's. */
export function jobArtifactsDir(automationRunId: number): string {
  return join(automationDir(), "test-results", `job-${automationRunId}`);
}

export function automationReportPath(automationRunId: number): string {
  return join(jobArtifactsDir(automationRunId), "report.json");
}

/** Runner stdout logs live under data/automation-logs (gitignored). */
export function automationLogsDir(): string {
  return join(process.cwd(), "data", "automation-logs");
}

export type ParsedStatus = "passed" | "failed" | "skipped";

export interface ParsedTest {
  spec: string;
  title: string;
  /** Playwright project name ("chromium", ...), "" when the report has none. */
  project?: string;
  /** Case IDs the test is tagged with (`@CAS-12` in its title, a
   *  describe title, or a `{ tag }` annotation), upper-cased. */
  caseIds?: string[];
  status: ParsedStatus;
  durationMs: number;
  error: string;
  screenshotPaths: string[];
}

export interface AutomationRunRow {
  id: number;
  suite_id: number;
  run_id: number;
  status: "in_progress" | "completed" | "failed";
  error: string;
  mapped_count: number;
  missing_count: number;
  unmatched_count: number;
  ambiguous_count: number;
  unknown_tag_count: number;
  evidence_error: string;
  created_at: string;
  finished_at: string | null;
}

// ---- Pure report parsing (unit-testable, no process spawned) ------------

interface ReportResult {
  status?: string;
  duration?: number;
  error?: { message?: string };
  attachments?: { contentType?: string; path?: string }[];
}

interface ReportSpec {
  title?: string;
  file?: string;
  /** Tags of the test; the JSON reporter writes them without the "@". */
  tags?: string[];
  tests?: { projectName?: string; results?: ReportResult[] }[];
}

interface ReportSuite {
  title?: string;
  file?: string;
  specs?: ReportSpec[];
  suites?: ReportSuite[];
}

/** Walk a Playwright JSON report (suites → specs → tests → results) and
 *  flatten it to one entry per test and project, using the last attempt's
 *  result. Case ID tags are read from the spec's `tags` (Playwright adds
 *  title tags and describe tags there) and, for older reports, from
 *  `@CAS-12` tokens in the test and describe titles. */
export function parsePlaywrightReport(report: unknown): ParsedTest[] {
  const out: ParsedTest[] = [];
  const root = (report ?? {}) as { suites?: ReportSuite[] };
  const walk = (suite: ReportSuite, outerIds: string[]) => {
    const suiteIds = [...outerIds];
    for (const id of caseIdsInText(suite.title ?? "")) {
      if (!suiteIds.includes(id)) suiteIds.push(id);
    }
    for (const spec of suite.specs ?? []) {
      // Keep the path relative to specs/ so same-named files in
      // different subfolders stay distinguishable (GAP-19). Playwright
      // reports paths relative to the config dir; absolute paths are
      // trimmed at the specs/ segment, falling back to the basename.
      const rawFile = (spec.file ?? suite.file ?? "").replace(/\\/g, "/");
      const specsAt = rawFile.lastIndexOf("/specs/");
      const specName =
        specsAt >= 0
          ? rawFile.slice(specsAt + "/specs/".length)
          : rawFile.startsWith("/")
            ? basename(rawFile)
            : rawFile.replace(/^\.\//, "");
      const caseIds = [...suiteIds];
      const tagIds = [
        ...(spec.tags ?? []).flatMap((tag) => {
          const id = typeof tag === "string" ? caseIdFromTag(tag) : null;
          return id ? [id] : [];
        }),
        ...caseIdsInText(spec.title ?? ""),
      ];
      for (const id of tagIds) {
        if (!caseIds.includes(id)) caseIds.push(id);
      }
      for (const test of spec.tests ?? []) {
        const results = test.results ?? [];
        const result = results[results.length - 1];
        if (!result) continue;
        const raw = result.status ?? "";
        const status: ParsedStatus =
          raw === "passed" || raw === "expected"
            ? "passed"
            : raw === "skipped"
              ? "skipped"
              : "failed";
        const message = result.error?.message ?? "";
        const error = status === "failed" ? message.split("\n")[0].slice(0, 500) : "";
        const screenshotPaths = (result.attachments ?? [])
          .filter((a) => (a.contentType ?? "").startsWith("image/") && a.path)
          .map((a) => a.path as string);
        out.push({
          spec: specName,
          title: spec.title ?? "",
          project: test.projectName ?? "",
          caseIds,
          status,
          durationMs: result.duration ?? 0,
          error,
          screenshotPaths,
        });
      }
    }
    for (const child of suite.suites ?? []) walk(child, suiteIds);
  };
  for (const suite of root.suites ?? []) walk(suite, []);
  return out;
}

export interface LinkedCase {
  id: number;
  /** The case's readable ID, such as "CAS-12"; "" or absent when unknown. */
  case_key?: string;
  automation_spec: string;
  automation_title: string;
}

export interface MappedResult {
  testCaseId: number;
  status: ParsedStatus;
  note: string;
  /** Every report test recorded on this case (usually one). */
  tests: ParsedTest[];
}

/** A test tagged with a case ID of the run's project that is not a case
 *  of this run (a typo, an archived case, or a case of another suite). */
export interface UnknownCaseTag {
  caseId: string;
  test: ParsedTest;
}

/** "demo.spec.ts › logs in [firefox]" — how a test is named in notes and logs. */
export function testLabel(t: ParsedTest): string {
  return `${t.spec} › ${t.title}${t.project ? ` [${t.project}]` : ""}`;
}

/**
 * Match report tests to the run's cases. A test is recorded on:
 *
 * - every case whose ID it is tagged with (`@CAS-12`), and
 * - the case linked to its exact (spec, title), when exactly one case
 *   links it. Legacy duplicate links (FIND-02) never pick a winner: the
 *   test is reported ambiguous for that link instead.
 *
 * When several tests land on one case (a describe tag, the same tag on
 * two tests, or one test in several Playwright projects), the case gets
 * one result: failed if any of them failed, else passed if any passed,
 * else skipped. A test that reaches no case is unmatched (logged, never
 * recorded). Tags naming a case ID of the run's project that is not in
 * the run are returned as unknown; tags of other projects' keys and
 * non-ID tags such as `@smoke` are ignored. Linked cases that got no
 * result are returned as missing. Unlinked, untagged cases are ignored.
 */
export function mapReportToCases(
  parsed: ParsedTest[],
  cases: LinkedCase[],
  options: { projectKey?: string } = {},
): {
  mapped: MappedResult[];
  unmatched: ParsedTest[];
  missing: LinkedCase[];
  ambiguous: ParsedTest[];
  unknownTags: UnknownCaseTag[];
} {
  const byCaseId = new Map<string, LinkedCase>();
  for (const c of cases) {
    if (c.case_key) byCaseId.set(c.case_key.toUpperCase(), c);
  }
  // Which tag prefixes count as "ours" when a tag names no case of the run.
  const ownKeys = new Set(
    options.projectKey
      ? [options.projectKey.toUpperCase()]
      : [...byCaseId.keys()].map(projectKeyOf),
  );
  const perCase = new Map<number, ParsedTest[]>();
  const record = (c: LinkedCase, t: ParsedTest) => {
    const tests = perCase.get(c.id) ?? [];
    if (!tests.includes(t)) tests.push(t);
    perCase.set(c.id, tests);
  };
  const unmatched: ParsedTest[] = [];
  const ambiguous: ParsedTest[] = [];
  const unknownTags: UnknownCaseTag[] = [];
  for (const t of parsed) {
    let reached = false;
    for (const id of t.caseIds ?? []) {
      const c = byCaseId.get(id);
      if (c) {
        record(c, t);
        reached = true;
      } else if (ownKeys.has(projectKeyOf(id))) {
        unknownTags.push({ caseId: id, test: t });
      }
    }
    const hits = cases.filter(
      (x) =>
        x.automation_spec !== "" &&
        x.automation_spec === t.spec &&
        x.automation_title === t.title,
    );
    if (hits.length === 1) {
      record(hits[0], t);
      reached = true;
    } else if (hits.length > 1) {
      ambiguous.push(t);
      continue;
    }
    if (!reached) unmatched.push(t);
  }

  const mapped: MappedResult[] = [];
  for (const [testCaseId, tests] of perCase) {
    const failed = tests.filter((t) => t.status === "failed");
    const status: ParsedStatus =
      failed.length > 0
        ? "failed"
        : tests.some((t) => t.status === "passed")
          ? "passed"
          : "skipped";
    let note = "";
    if (failed.length > 0) {
      note =
        tests.length === 1
          ? failed[0].error
          : failed
              .map((t) => `${testLabel(t)}: ${t.error || "failed"}`)
              .join("\n")
              .slice(0, 500);
    }
    mapped.push({ testCaseId, status, note, tests });
  }
  const missing = cases.filter(
    (c) => c.automation_spec !== "" && c.automation_title !== "" && !perCase.has(c.id),
  );
  return { mapped, unmatched, missing, ambiguous, unknownTags };
}

/** Escape a test title for use inside a Playwright --grep regex. */
export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Suite-scoped Playwright arguments: the spec files linked from the
 * suite's cases plus the files tagged with their case IDs, filtered to
 * the linked titles and the tagged IDs. Titles match as a regex against
 * Playwright's full title, so a linked title that is a substring of
 * another test in a loaded file can also execute that test; its result
 * is then reported unmatched, never recorded on a case.
 */
export function scopedPlaywrightArgs(
  linked: LinkedCase[],
  tagged: { files: string[]; caseIds: string[] } = { files: [], caseIds: [] },
): string[] {
  const files = [
    ...new Set([...linked.map((c) => c.automation_spec), ...tagged.files]),
  ].sort();
  const titles = [...new Set(linked.map((c) => c.automation_title))];
  const ids = [...new Set(tagged.caseIds.map((id) => id.toUpperCase()))].sort();
  const grep = [...titles.map(escapeRegExp), ...ids.map(caseIdGrep)].join("|");
  return ["test", ...files.map((f) => `specs/${f}`), "--grep", grep];
}

/** The specs folder the runner executes from. */
export function specsDir(): string {
  return join(automationDir(), "specs");
}

export interface AutomationScope {
  /** Cases linked by spec + title. */
  linked: LinkedCase[];
  /** Spec file -> this suite's case IDs tagged in it (text scan). */
  tagged: Map<string, string[]>;
}

/** What an automation run of these cases would execute: the linked
 *  cases and the spec files that mention their IDs as `@CAS-12` tags. */
export function automationScope(cases: LinkedCase[], dir = specsDir()): AutomationScope {
  const linked = cases.filter((c) => c.automation_spec !== "" && c.automation_title !== "");
  const ids = cases.flatMap((c) => (c.case_key ? [c.case_key] : []));
  return { linked, tagged: findTaggedSpecFiles(dir, ids) };
}

/** Distinct case IDs across a tagged-files map, sorted. */
export function taggedCaseIds(tagged: Map<string, string[]>): string[] {
  return [...new Set([...tagged.values()].flat())].sort();
}

/** Best-effort scan of the Playwright test-results output for PNG files
 *  belonging to a failed test (directory names are derived from the spec
 *  file and test title). Returns existing file paths only. */
export function findScreenshots(
  testResultsDir: string,
  spec: string,
  title: string,
): string[] {
  const found: string[] = [];
  const slug = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40);
  const specSlug = slug(spec.replace(/\.spec\.ts$/, ""));
  const titleSlug = slug(title);
  const walk = (dir: string) => {
    let entries: string[] = [];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = join(dir, entry);
      let st;
      try {
        st = statSync(path);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        walk(path);
        continue;
      }
      if (!/\.png$/i.test(entry)) continue;
      const rel = path.slice(testResultsDir.length + 1).toLowerCase();
      if (rel.includes(specSlug) || (titleSlug !== "" && rel.includes(titleSlug))) {
        found.push(path);
      }
    }
  };
  walk(testResultsDir);
  return found;
}

// ---- Run state ------------------------------------------------------------

let runningAutomationRunId: number | null = null;

/** True when an automation run is currently in progress. */
export async function isAutomationRunning(db: Queries): Promise<boolean> {
  if (runningAutomationRunId !== null) return true;
  const row = await db.get(
    "SELECT 1 FROM automation_runs WHERE status = 'in_progress' LIMIT 1",
  );
  return row !== undefined;
}

/** On API boot, a job left in_progress by a restart can never finish —
 *  mark it failed and close its run in the same transaction, so no run
 *  stays "in progress" forever (FIND-04). Idempotent: a second call
 *  changes nothing, including timestamps. */
export async function markStaleAutomationRunsFailed(db: Db): Promise<void> {
  await db.tx(async (tx) => {
    await tx.run(
      `UPDATE runs SET status = 'completed', completed_at = now()
        WHERE status = 'in_progress' AND id IN
          (SELECT run_id FROM automation_runs WHERE status = 'in_progress')`,
    );
    await tx.run(
      `UPDATE automation_runs SET status = 'failed',
         error = 'Server restarted while the run was in progress',
         finished_at = now() WHERE status = 'in_progress'`,
    );
  });
  runningAutomationRunId = null;
}

function automationLogPath(automationRunId: number): string {
  return join(automationLogsDir(), `${automationRunId}.log`);
}

export function getAutomationLogTail(automationRunId: number, lines: number): string {
  try {
    const content = readFileSync(automationLogPath(automationRunId), "utf-8");
    return content.split("\n").slice(-lines).join("\n");
  } catch {
    return "";
  }
}

function readAutomationLog(automationRunId: number): string {
  try {
    return readFileSync(automationLogPath(automationRunId), "utf-8");
  } catch {
    return "";
  }
}

/** Keep the tail of a log when it is too big to attach as evidence. */
function truncateToLimit(data: Buffer): Buffer {
  if (data.length <= MAX_ATTACHMENT_BYTES) return data;
  const note = Buffer.from("[truncated — showing the last 10 MB]\n", "utf-8");
  return Buffer.concat([
    note,
    data.subarray(data.length - (MAX_ATTACHMENT_BYTES - note.length)),
  ]);
}

// ---- Spawning -------------------------------------------------------------

function findPlaywrightBinary(): string | null {
  const candidates = [
    join(automationDir(), "node_modules", ".bin", "playwright"),
    join(resolve(automationDir(), "..", ".."), "node_modules", ".bin", "playwright"),
    join(process.cwd(), "node_modules", ".bin", "playwright"),
  ];
  for (const c of candidates) {
    try {
      if (statSync(c).isFile()) return c;
    } catch {
      // try the next candidate
    }
  }
  return null;
}

export interface JobOutcome {
  mapped: number;
  missing: number;
  unmatched: number;
  ambiguous: number;
  unknownTags: number;
  evidenceError: string;
}

async function markAutomationFinished(
  db: Db,
  automationRunId: number,
  runId: number,
  status: "completed" | "failed",
  error: string,
  outcome?: JobOutcome,
): Promise<void> {
  // The job row still says in_progress until the commit below, so another
  // start is refused until both rows are final.
  runningAutomationRunId = null;
  await db.tx(async (tx) => {
    await tx.run(
      `UPDATE automation_runs SET status = $1, error = $2, finished_at = now(),
         mapped_count = $3, missing_count = $4, unmatched_count = $5,
         ambiguous_count = $6, unknown_tag_count = $7, evidence_error = $8
       WHERE id = $9`,
      [
        status,
        error,
        outcome?.mapped ?? 0,
        outcome?.missing ?? 0,
        outcome?.unmatched ?? 0,
        outcome?.ambiguous ?? 0,
        outcome?.unknownTags ?? 0,
        outcome?.evidenceError ?? "",
        automationRunId,
      ],
    );
    await tx.run("UPDATE runs SET status = 'completed', completed_at = now() WHERE id = $1", [
      runId,
    ]);
  });
}

/** Never throws: it runs in process callbacks, where nothing could catch.
 *  Retries for a while, so a short database restart does not leave the job
 *  in progress; after that the next API start closes it
 *  (markStaleAutomationRunsFailed). */
async function finishFailed(
  db: Db,
  automationRunId: number,
  runId: number,
  error: string,
): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await markAutomationFinished(db, automationRunId, runId, "failed", error);
      return;
    } catch (err) {
      console.error(`M4 runner: could not mark automation run ${automationRunId} failed:`, err);
      if (attempt === 10) return;
      await sleep(1000);
    }
  }
}

const UPSERT_RESULT_SQL = `INSERT INTO results (run_id, test_case_id, status, note)
  VALUES ($1, $2, $3, $4)
  ON CONFLICT (run_id, test_case_id)
  DO UPDATE SET status = excluded.status, note = excluded.note
  RETURNING id`;

/** Exported for regression tests (AT-01/02/07/08). */
export async function finishRun(
  db: Db,
  automationRunId: number,
  runId: number,
  code: number | null,
): Promise<void> {
  try {
    const reportFile = automationReportPath(automationRunId);
    if (!existsSync(reportFile)) {
      const tail = getAutomationLogTail(automationRunId, 20);
      await markAutomationFinished(
        db,
        automationRunId,
        runId,
        "failed",
        code !== 0
          ? `Playwright exited with code ${code} and produced no report. Last log lines:\n${tail}`
          : "Playwright exited without producing a report.",
      );
      return;
    }
    let report: unknown;
    try {
      report = JSON.parse(readFileSync(reportFile, "utf-8"));
    } catch (err) {
      await markAutomationFinished(
        db,
        automationRunId,
        runId,
        "failed",
        `Could not parse the Playwright report: ${(err as Error).message}`,
      );
      return;
    }
    const parsed = parsePlaywrightReport(report);
    // Map against the run's own copy of its cases, so a
    // case edited or archived while Playwright ran is still matched the
    // way it was linked when the run started.
    const linked = await db.all<LinkedCase>(
      `SELECT test_case_id AS id, case_key, automation_spec, automation_title FROM run_cases
        WHERE run_id = $1
        ORDER BY sort_order, id`,
      [runId],
    );
    const project = await db.get<{ key: string | null }>(
      `SELECT p.key FROM runs r
         JOIN suites s ON s.id = r.suite_id
         JOIN projects p ON p.id = s.project_id
        WHERE r.id = $1`,
      [runId],
    );
    const { mapped, unmatched, missing, ambiguous, unknownTags } = mapReportToCases(
      parsed,
      linked,
      { projectKey: project?.key ?? undefined },
    );
    const unknownIds = new Set(unknownTags.map((u) => u.caseId));

    const resultIds = new Map<number, number>();
    for (const m of mapped) {
      const row = await db.get<{ id: number }>(UPSERT_RESULT_SQL, [
        runId,
        m.testCaseId,
        m.status,
        m.note,
      ]);
      resultIds.set(m.testCaseId, row!.id);
    }

    const summaryLine =
      `[Caserra] automation run ${automationRunId}: ${mapped.length} result(s) recorded, ` +
      `${unmatched.length} unmatched test(s), ${missing.length} linked case(s) with no matching test` +
      (ambiguous.length > 0
        ? `, ${ambiguous.length} ambiguous test(s) skipped because multiple cases link them`
        : "") +
      (unknownIds.size > 0
        ? `, ${unknownIds.size} tagged case ID(s) not in this run (${[...unknownIds].join(", ")})`
        : "") +
      `.`;
    const unknownLines = unknownTags.map(
      (u) => `[Caserra] @${u.caseId} on ${testLabel(u.test)} is not a case in this run; not recorded.`,
    );
    // The mapping summary always lands in the job log, even when no case
    // matched and there is no result to attach evidence to (ARCH-05).
    // finishRun creates the log directory itself rather than relying on
    // startAutomationRun having done it, and a failed append is reported
    // through evidence_error instead of being dropped.
    const evidenceErrors: string[] = [];
    try {
      mkdirSync(automationLogsDir(), { recursive: true });
      appendFileSync(
        automationLogPath(automationRunId),
        `\n${[...unknownLines, summaryLine].join("\n")}\n`,
      );
    } catch (err) {
      evidenceErrors.push(`job log: ${(err as Error).message}`);
    }
    const logContent = readAutomationLog(automationRunId);
    const logData = truncateToLimit(Buffer.from(logContent, "utf-8"));
    const reportRaw = readFileSync(reportFile);
    // A truncated JSON report would be unparseable evidence; attach an
    // explicit placeholder instead of silently cutting the file.
    const reportData =
      reportRaw.length <= MAX_ATTACHMENT_BYTES
        ? reportRaw
        : Buffer.from(
            JSON.stringify({
              truncated: true,
              bytes: reportRaw.length,
              note: "Playwright report exceeded the 10 MB attachment limit and was not stored.",
            }),
            "utf-8",
          );

    // Evidence storage failures must not hide recorded results, and
    // recorded results must not hide evidence failures (ARCH-04): the
    // job completes with evidence_error set, shown separately in the UI.
    const storeEvidence = async (
      resultId: number,
      filename: string,
      mime: string,
      data: Buffer,
    ) => {
      try {
        await storeAttachment(db, resultId, filename, mime, data);
      } catch (err) {
        evidenceErrors.push(`${filename}: ${(err as Error).message}`);
      }
    };
    const failedIds = mapped.filter((m) => m.status === "failed").map((m) => m.testCaseId);
    const logTargets =
      failedIds.length > 0 ? failedIds : mapped.slice(0, 1).map((m) => m.testCaseId);
    for (const caseId of logTargets) {
      const resultId = resultIds.get(caseId);
      if (resultId === undefined) continue;
      await storeEvidence(resultId, "playwright-stdout.log", "text/plain", logData);
    }
    const firstId = mapped.length > 0 ? resultIds.get(mapped[0].testCaseId) : undefined;
    if (firstId !== undefined) {
      await storeEvidence(firstId, "playwright-report.json", "application/json", reportData);
    }

    const testResultsDir = join(jobArtifactsDir(automationRunId), "output");
    for (const m of mapped) {
      const resultId = resultIds.get(m.testCaseId);
      if (resultId === undefined) continue;
      for (const t of m.tests) {
        if (t.status !== "failed") continue;
        const paths =
          t.screenshotPaths.length > 0
            ? t.screenshotPaths
            : findScreenshots(testResultsDir, t.spec, t.title);
        for (const p of paths) {
          try {
            const data = readFileSync(p);
            if (data.length > MAX_ATTACHMENT_BYTES) continue;
            await storeEvidence(resultId, basename(p), "image/png", data);
          } catch {
            // A missing or unreadable screenshot must not fail the run.
          }
        }
      }
    }

    await markAutomationFinished(db, automationRunId, runId, "completed", "", {
      mapped: mapped.length,
      missing: missing.length,
      unmatched: unmatched.length,
      ambiguous: ambiguous.length,
      unknownTags: unknownIds.size,
      evidenceError: evidenceErrors.join("; "),
    });
  } catch (err) {
    await finishFailed(
      db,
      automationRunId,
      runId,
      `Runner failed while finishing the run: ${(err as Error).message}`,
    );
  }
}

/**
 * Create the run + automation_runs rows, spawn Playwright in the
 * background, and return immediately. The caller answers 202 with the
 * ids. Never throws for a missing Playwright install — that marks the
 * run failed with a clear error instead.
Returns null when another
 * automation run is already in progress.
 */
export async function startAutomationRun(
  db: Db,
  suiteId: number,
): Promise<{ automationRunId: number; runId: number } | null> {
  const name = `Automation run ${new Date().toISOString().slice(0, 16).replace("T", " ")}`;
  // Run, snapshot, and job in one transaction: no orphan run or job.
  let runIdNum = 0;
  let automationRunIdNum = 0;
  // Scope execution to this suite's linked specs and titles and the spec
  // files tagged with its case IDs, taken from the run snapshot so mid-run
  // edits cannot change what executes.
  let snapshot: LinkedCase[] = [];
  try {
    await db.tx(async (tx) => {
      const run = await tx.get<{ id: number }>(
        "INSERT INTO runs (suite_id, name) VALUES ($1, $2) RETURNING id",
        [suiteId, name],
      );
      runIdNum = run!.id;
      await snapshotRunCases(tx, runIdNum, suiteId);
      const job = await tx.get<{ id: number }>(
        `INSERT INTO automation_runs (suite_id, run_id, status)
         VALUES ($1, $2, 'in_progress') RETURNING id`,
        [suiteId, runIdNum],
      );
      automationRunIdNum = job!.id;
      snapshot = await tx.all<LinkedCase>(
        `SELECT test_case_id AS id, case_key, automation_spec, automation_title FROM run_cases
          WHERE run_id = $1
          ORDER BY sort_order, id`,
        [runIdNum],
      );
    });
  } catch (err) {
    // The database allows one job in progress; a start that arrived at the
    // same moment won, and this run was rolled back.
    if (uniqueViolation(err) === "automation_runs_one_in_progress") return null;
    throw err;
  }
  runningAutomationRunId = automationRunIdNum;

  // Setup failures (log/artifacts directories) fail the job cleanly and
  // release the runner lock instead of wedging it (ARCH-03).
  try {
    mkdirSync(automationLogsDir(), { recursive: true });
    writeFileSync(automationLogPath(automationRunIdNum), "");
    // Job numbers start again at 1 in a new database, so an earlier one may
    // have left a report under the same number.
    rmSync(jobArtifactsDir(automationRunIdNum), { recursive: true, force: true });
    mkdirSync(jobArtifactsDir(automationRunIdNum), { recursive: true });
  } catch (err) {
    await finishFailed(
      db,
      automationRunIdNum,
      runIdNum,
      `Could not prepare automation storage: ${(err as Error).message}`,
    );
    return { automationRunId: automationRunIdNum, runId: runIdNum };
  }

  const bin = findPlaywrightBinary();
  if (!bin) {
    await finishFailed(
      db,
      automationRunIdNum,
      runIdNum,
      "Playwright is not installed — run `npm install` in the repo root, then `npx playwright install chromium` inside apps/automation.",
    );
    return { automationRunId: automationRunIdNum, runId: runIdNum };
  }

  const { linked, tagged } = automationScope(snapshot);
  if (linked.length === 0 && tagged.size === 0) {
    await finishFailed(
      db,
      automationRunIdNum,
      runIdNum,
      "No cases in this suite are linked to automation or tagged in a Playwright spec (for example @CAS-12), so there is nothing to run.",
    );
    return { automationRunId: automationRunIdNum, runId: runIdNum };
  }
  const specFiles = [...new Set(linked.map((c) => c.automation_spec))];
  const taggedFiles = [...tagged.keys()];
  const taggedIds = taggedCaseIds(tagged);
  const missingFiles = specFiles.filter(
    (f) => !existsSync(join(automationDir(), "specs", f)),
  );
  if (missingFiles.length > 0) {
    await finishFailed(
      db,
      automationRunIdNum,
      runIdNum,
      `Linked spec file(s) not found under apps/automation/specs: ${missingFiles.join(", ")}. Nothing was executed.`,
    );
    return { automationRunId: automationRunIdNum, runId: runIdNum };
  }
  const scopeParts: string[] = [];
  if (linked.length > 0) {
    scopeParts.push(`${linked.length} linked case(s) in ${specFiles.join(", ")}`);
  }
  if (taggedIds.length > 0) {
    scopeParts.push(
      `${taggedIds.length} tagged case ID(s) (${taggedIds.join(", ")}) in ${taggedFiles.join(", ")}`,
    );
  }
  writeFileSync(
    automationLogPath(automationRunIdNum),
    `[Caserra] scoped to suite ${suiteId}: ${scopeParts.join("; ")}\n`,
  );

  const timeoutMs = Number(process.env.CASERRA_AUTOMATION_TIMEOUT_MS ?? 10 * 60 * 1000);
  // Specs get the API's environment, except the database password.
  const { CASERRA_DATABASE_URL: _databaseUrl, ...env } = process.env;
  const args = scopedPlaywrightArgs(linked, { files: taggedFiles, caseIds: taggedIds });
  const child = spawn(bin, args, {
    cwd: automationDir(),
    env: { ...env, CASERRA_JOB_DIR: jobArtifactsDir(automationRunIdNum) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const logStream = createWriteStream(automationLogPath(automationRunIdNum), { flags: "a" });
  child.stdout.on("data", (d: Buffer) => logStream.write(d));
  child.stderr.on("data", (d: Buffer) => logStream.write(d));

  let finished = false;
  const timer = setTimeout(() => {
    if (finished) return;
    finished = true;
    child.kill("SIGTERM");
    logStream.end();
    void finishFailed(
      db,
      automationRunIdNum,
      runIdNum,
      `Automation run timed out after ${Math.round(timeoutMs / 1000)}s.`,
    );
  }, timeoutMs);
  child.on("error", (err) => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    logStream.end();
    void finishFailed(
      db,
      automationRunIdNum,
      runIdNum,
      `Could not start Playwright: ${err.message}`,
    );
  });
  child.on("close", (code) => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    logStream.end(() => void finishRun(db, automationRunIdNum, runIdNum, code));
  });

  return { automationRunId: automationRunIdNum, runId: runIdNum };
}
