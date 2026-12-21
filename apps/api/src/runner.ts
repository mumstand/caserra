import { spawn } from "node:child_process";
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { DatabaseSync } from "node:sqlite";
import { createRunWithSnapshot } from "./runCases.js";
import { MAX_ATTACHMENT_BYTES, storeAttachment } from "./uploads.js";

/**
 * The local Playwright runner (milestone M4).
 *
 * The API only ever runs specs from apps/automation — the endpoint takes a
 * suite id only and accepts no spec path from the client. A run is async:
 * POST /api/suites/:id/automation-run creates the run and returns 202
 * immediately, then the Playwright process runs in the background and its
 * JSON report is parsed into results on the matching cases through the
 * same upsert the manual results endpoint uses. One run at a time, local
 * machine only, no sandboxing — only run specs from the repo you trust.
 */

/** Where the Playwright specs live. Resolved from this file, so it is
 *  correct both under tsx (src/) and after build (dist/). */
export function automationDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return resolve(here, "..", "..", "automation");
}

export function automationReportPath(): string {
  return join(automationDir(), "test-results", "report.json");
}

/** Runner stdout logs live under data/automation-logs (gitignored). */
export function automationLogsDir(): string {
  return join(process.cwd(), "data", "automation-logs");
}

export type ParsedStatus = "passed" | "failed" | "skipped";

export interface ParsedTest {
  spec: string;
  title: string;
  status: ParsedStatus;
  durationMs: number;
  error: string;
  screenshotPaths: string[];
}

export interface AutomationRunRow {
  id: number;
  suite_id: number;
  run_id: number | null;
  status: "in_progress" | "completed" | "failed";
  error: string;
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
  tests?: { results?: ReportResult[] }[];
}

interface ReportSuite {
  file?: string;
  specs?: ReportSpec[];
  suites?: ReportSuite[];
}

/** Walk a Playwright JSON report (suites → specs → tests → results) and
 *  flatten it to one entry per test, using the last attempt's result. */
export function parsePlaywrightReport(report: unknown): ParsedTest[] {
  const out: ParsedTest[] = [];
  const root = (report ?? {}) as { suites?: ReportSuite[] };
  const walk = (suite: ReportSuite) => {
    for (const spec of suite.specs ?? []) {
      const specName = basename(spec.file ?? suite.file ?? "");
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
          status,
          durationMs: result.duration ?? 0,
          error,
          screenshotPaths,
        });
      }
    }
    for (const child of suite.suites ?? []) walk(child);
  };
  for (const suite of root.suites ?? []) walk(suite);
  return out;
}

export interface LinkedCase {
  id: number;
  automation_spec: string;
  automation_title: string;
}

export interface MappedResult {
  testCaseId: number;
  spec: string;
  title: string;
  status: ParsedStatus;
  note: string;
}

/** Match report tests to linked cases on (spec, title) exactly. Unmatched
 *  report tests are returned separately (logged, never recorded as
 *  results); linked cases with no matching test are returned as missing
 *  (left untested). Unlinked cases are ignored entirely. */
export function mapReportToCases(
  parsed: ParsedTest[],
  cases: LinkedCase[],
): { mapped: MappedResult[]; unmatched: ParsedTest[]; missing: LinkedCase[] } {
  const mapped: MappedResult[] = [];
  const unmatched: ParsedTest[] = [];
  const matched = new Set<number>();
  for (const t of parsed) {
    const c = cases.find(
      (x) => x.automation_spec === t.spec && x.automation_title === t.title,
    );
    if (!c) {
      unmatched.push(t);
      continue;
    }
    matched.add(c.id);
    mapped.push({
      testCaseId: c.id,
      spec: t.spec,
      title: t.title,
      status: t.status,
      note: t.status === "failed" ? t.error : "",
    });
  }
  const missing = cases.filter(
    (c) => c.automation_spec !== "" && c.automation_title !== "" && !matched.has(c.id),
  );
  return { mapped, unmatched, missing };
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
export function isAutomationRunning(db: DatabaseSync): boolean {
  if (runningAutomationRunId !== null) return true;
  const row = db
    .prepare("SELECT 1 FROM automation_runs WHERE status = 'in_progress' LIMIT 1")
    .get();
  return row !== undefined;
}

/** On API boot, a run left in_progress by a restart can never finish —
 *  mark it failed so it does not wedge the runner forever. */
export function markStaleAutomationRunsFailed(db: DatabaseSync): void {
  db.prepare(
    `UPDATE automation_runs SET status = 'failed',
       error = 'Server restarted while the run was in progress',
       finished_at = datetime('now') WHERE status = 'in_progress'`,
  ).run();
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

function markAutomationFinished(
  db: DatabaseSync,
  automationRunId: number,
  runId: number,
  status: "completed" | "failed",
  error: string,
): void {
  runningAutomationRunId = null;
  db.prepare(
    `UPDATE automation_runs SET status = ?, error = ?, finished_at = datetime('now')
     WHERE id = ?`,
  ).run(status, error, automationRunId);
  db.prepare(
    "UPDATE runs SET status = 'completed', completed_at = datetime('now') WHERE id = ?",
  ).run(runId);
}

function finishFailed(
  db: DatabaseSync,
  automationRunId: number,
  runId: number,
  error: string,
): void {
  try {
    markAutomationFinished(db, automationRunId, runId, "failed", error);
  } catch (err) {
    console.error(`M4 runner: could not mark automation run ${automationRunId} failed:`, err);
  }
}

const UPSERT_RESULT_SQL = `INSERT INTO results (run_id, test_case_id, status, note)
  VALUES (?, ?, ?, ?)
  ON CONFLICT (run_id, test_case_id)
  DO UPDATE SET status = excluded.status, note = excluded.note`;

function finishRun(
  db: DatabaseSync,
  automationRunId: number,
  runId: number,
  code: number | null,
): void {
  try {
    const reportFile = automationReportPath();
    if (!existsSync(reportFile)) {
      const tail = getAutomationLogTail(automationRunId, 20);
      markAutomationFinished(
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
      markAutomationFinished(
        db,
        automationRunId,
        runId,
        "failed",
        `Could not parse the Playwright report: ${(err as Error).message}`,
      );
      return;
    }
    const parsed = parsePlaywrightReport(report);
    // Map against the run's own copy of its cases (migration 005), so a
    // case edited or archived while Playwright ran is still matched the
    // way it was linked when the run started.
    const linked = db
      .prepare(
        `SELECT test_case_id AS id, automation_spec, automation_title FROM run_cases
         WHERE run_id = ?
         ORDER BY sort_order, id`,
      )
      .all(runId) as unknown as LinkedCase[];
    const { mapped, unmatched, missing } = mapReportToCases(parsed, linked);

    const upsert = db.prepare(UPSERT_RESULT_SQL);
    const resultIds = new Map<number, number>();
    for (const m of mapped) {
      upsert.run(runId, m.testCaseId, m.status, m.note);
      const row = db
        .prepare("SELECT id FROM results WHERE run_id = ? AND test_case_id = ?")
        .get(runId, m.testCaseId) as { id: number };
      resultIds.set(m.testCaseId, row.id);
    }

    const logContent =
      readAutomationLog(automationRunId) +
      `\n[Caserra] automation run ${automationRunId}: ${mapped.length} result(s) recorded, ` +
      `${unmatched.length} unmatched test(s), ${missing.length} linked case(s) with no matching test.\n`;
    const logData = truncateToLimit(Buffer.from(logContent, "utf-8"));
    const reportData = truncateToLimit(readFileSync(reportFile));

    const failedIds = mapped.filter((m) => m.status === "failed").map((m) => m.testCaseId);
    const logTargets =
      failedIds.length > 0 ? failedIds : mapped.slice(0, 1).map((m) => m.testCaseId);
    for (const caseId of logTargets) {
      const resultId = resultIds.get(caseId);
      if (resultId === undefined) continue;
      storeAttachment(db, resultId, "playwright-stdout.log", "text/plain", logData);
    }
    const firstId = mapped.length > 0 ? resultIds.get(mapped[0].testCaseId) : undefined;
    if (firstId !== undefined) {
      storeAttachment(db, firstId, "playwright-report.json", "application/json", reportData);
    }

    const testResultsDir = join(automationDir(), "test-results");
    for (const t of parsed) {
      if (t.status !== "failed") continue;
      const m = mapped.find((x) => x.spec === t.spec && x.title === t.title);
      if (!m) continue;
      const resultId = resultIds.get(m.testCaseId);
      if (resultId === undefined) continue;
      const paths =
        t.screenshotPaths.length > 0
          ? t.screenshotPaths
          : findScreenshots(testResultsDir, t.spec, t.title);
      for (const p of paths) {
        try {
          const data = readFileSync(p);
          if (data.length > MAX_ATTACHMENT_BYTES) continue;
          storeAttachment(db, resultId, basename(p), "image/png", data);
        } catch {
          // A missing or unreadable screenshot must not fail the run.
        }
      }
    }

    markAutomationFinished(db, automationRunId, runId, "completed", "");
  } catch (err) {
    markAutomationFinished(
      db,
      automationRunId,
      runId,
      "failed",
      `Runner failed while finishing the run: ${(err as Error).message}`,
    );
  }
}

/**
 * Create the run + automation_runs rows, spawn Playwright in the
 * background, and return immediately. The caller answers 202 with the
 * ids. Never throws for a missing Playwright install — that marks the
 * run failed with a clear error instead.
 */
export function startAutomationRun(
  db: DatabaseSync,
  suiteId: number,
): { automationRunId: number; runId: number } {
  const name = `Automation run ${new Date().toISOString().slice(0, 16).replace("T", " ")}`;
  const runId = createRunWithSnapshot(db, suiteId, name);
  const { lastInsertRowid: automationRunId } = db
    .prepare("INSERT INTO automation_runs (suite_id, run_id, status) VALUES (?, ?, 'in_progress')")
    .run(suiteId, Number(runId));
  const automationRunIdNum = Number(automationRunId);
  const runIdNum = Number(runId);
  runningAutomationRunId = automationRunIdNum;

  mkdirSync(automationLogsDir(), { recursive: true });
  writeFileSync(automationLogPath(automationRunIdNum), "");

  const bin = findPlaywrightBinary();
  if (!bin) {
    finishFailed(
      db,
      automationRunIdNum,
      runIdNum,
      "Playwright is not installed — run `npm install` in the repo root, then `npx playwright install chromium` inside apps/automation.",
    );
    return { automationRunId: automationRunIdNum, runId: runIdNum };
  }

  const timeoutMs = Number(process.env.CASERRA_AUTOMATION_TIMEOUT_MS ?? 10 * 60 * 1000);
  const child = spawn(bin, ["test"], {
    cwd: automationDir(),
    env: process.env,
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
    finishFailed(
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
    finishFailed(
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
    logStream.end(() => finishRun(db, automationRunIdNum, runIdNum, code));
  });

  return { automationRunId: automationRunIdNum, runId: runIdNum };
}
