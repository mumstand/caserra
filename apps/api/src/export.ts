import type { DatabaseSync } from "node:sqlite";
import { listRunCases, parseRunCaseSteps } from "./runCases.js";
import { summarizeResults, type ResultStatus, type RunSummary } from "./summary.js";

/**
 * Export a suite's test cases or a run's results as CSV or JSON.
 *
 * CSV is written for spreadsheets (Excel, Google Sheets, LibreOffice):
 * UTF-8 with a byte order mark so Excel reads non-ASCII text correctly,
 * CRLF line endings, RFC 4180 quoting, and steps as one numbered,
 * multi-line cell. JSON is the same data for scripts and backups.
 * Exports are read-only: they never change the database.
 */

export const EXPORT_FORMATS = ["csv", "json"] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

export function isExportFormat(value: unknown): value is ExportFormat {
  return typeof value === "string" && (EXPORT_FORMATS as readonly string[]).includes(value);
}

// ---- CSV ------------------------------------------------------------------

const UTF8_BOM = "\uFEFF";

/**
 * Spreadsheets run a cell that starts with = + - @ (or a tab / carriage
 * return) as a formula. A test case title such as "=HYPERLINK(...)" must
 * stay text, so such cells get a leading apostrophe (OWASP CSV injection
 * guidance). JSON exports are not changed.
 */
export function neutralizeFormula(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

export function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  const text = typeof value === "number" ? String(value) : neutralizeFormula(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv(header: string[], rows: (string | number | null | undefined)[][]): string {
  const lines = [header, ...rows].map((row) => row.map(csvCell).join(","));
  return UTF8_BOM + lines.join("\r\n") + "\r\n";
}

/** Steps as one cell: "1. Open the login page\n2. Sign in". */
export function numberedSteps(steps: string[]): string {
  return steps.map((s, i) => `${i + 1}. ${s}`).join("\n");
}

// ---- File names -------------------------------------------------------------

/** "Checkout regression!" -> "checkout-regression"; never empty. */
export function slugify(value: string, fallback = "export"): string {
  const slug = value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
  return slug || fallback;
}

/** Content-Disposition value with a plain ASCII file name. */
export function attachmentDisposition(filename: string): string {
  const safe = filename.replace(/[^A-Za-z0-9._-]/g, "_");
  return `attachment; filename="${safe}"`;
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

// ---- Suite cases -----------------------------------------------------------

interface SuiteRow {
  id: number;
  project_id: number;
  name: string;
}

interface CaseRow {
  id: number;
  case_key: string;
  title: string;
  description: string;
  priority: string;
  preconditions: string;
  steps: string;
  expected_result: string;
  requirement_link: string;
  automation_spec: string;
  automation_title: string;
  version: number;
  updated_at: string;
}

function parseStepList(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((s): s is string => typeof s === "string") : [];
  } catch {
    return [];
  }
}

export const SUITE_CASES_CSV_HEADER = [
  "Case ID",
  "Title",
  "Description",
  "Priority",
  "Preconditions",
  "Steps",
  "Expected result",
  "Requirement",
  "Automation spec",
  "Automation title",
  "Version",
  "Updated at (UTC)",
  "Internal ID",
];

export interface ExportFile {
  filename: string;
  contentType: string;
  body: string;
}

/** Active (not archived) cases of a suite, in suite order. */
export function exportSuiteCases(
  db: DatabaseSync,
  suite: SuiteRow,
  format: ExportFormat,
): ExportFile {
  const rows = db
    .prepare(
      `SELECT id, case_key, title, description, priority, preconditions, steps, expected_result,
              requirement_link, automation_spec, automation_title, version, updated_at
         FROM test_cases
        WHERE suite_id = ? AND archived_at IS NULL
        ORDER BY sort_order, id`,
    )
    .all(suite.id) as unknown as CaseRow[];
  const cases = rows.map((r) => ({ ...r, steps: parseStepList(r.steps) }));
  const base = `caserra-${slugify(suite.name, `suite-${suite.id}`)}-cases-${today()}`;

  if (format === "json") {
    return {
      filename: `${base}.json`,
      contentType: "application/json; charset=utf-8",
      body: JSON.stringify(
        {
          exported_at: new Date().toISOString(),
          suite: { id: suite.id, project_id: suite.project_id, name: suite.name },
          cases,
        },
        null,
        2,
      ),
    };
  }

  return {
    filename: `${base}.csv`,
    contentType: "text/csv; charset=utf-8",
    body: toCsv(
      SUITE_CASES_CSV_HEADER,
      cases.map((c) => [
        c.case_key,
        c.title,
        c.description,
        c.priority,
        c.preconditions,
        numberedSteps(c.steps),
        c.expected_result,
        c.requirement_link,
        c.automation_spec,
        c.automation_title,
        c.version,
        c.updated_at,
        c.id,
      ]),
    ),
  };
}

// ---- Run results ------------------------------------------------------------

interface RunRow {
  id: number;
  suite_id: number;
  name: string;
  status: string;
  created_at: string;
  completed_at: string | null;
}

interface ResultRow {
  id: number;
  test_case_id: number;
  status: ResultStatus;
  note: string;
  created_at: string;
}

export const RUN_RESULTS_CSV_HEADER = [
  "Case ID",
  "Title",
  "Priority",
  "Requirement",
  "Steps",
  "Expected result",
  "Status",
  "Note",
  "Evidence files",
  "Case version",
  "Internal ID",
];

/**
 * A run's results, one row per case in the run's own copy of its cases
 * (migration 005), so the export shows the wording the tester saw even if
 * the case was edited or archived later. Cases with no result are
 * "untested".
 */
export function exportRunResults(
  db: DatabaseSync,
  run: RunRow,
  suiteName: string,
  format: ExportFormat,
): ExportFile {
  const cases = listRunCases(db, run.id).map(parseRunCaseSteps);
  const results = db
    .prepare("SELECT id, test_case_id, status, note, created_at FROM results WHERE run_id = ?")
    .all(run.id) as unknown as ResultRow[];
  const evidence = db
    .prepare(
      `SELECT a.result_id, a.filename
         FROM attachments a JOIN results r ON r.id = a.result_id
        WHERE r.run_id = ?
        ORDER BY a.id`,
    )
    .all(run.id) as unknown as { result_id: number; filename: string }[];

  const resultByCase = new Map(results.map((r) => [r.test_case_id, r]));
  const filesByResult = new Map<number, string[]>();
  for (const e of evidence) {
    const list = filesByResult.get(e.result_id) ?? [];
    list.push(e.filename);
    filesByResult.set(e.result_id, list);
  }

  const rows = cases.map((c) => {
    const result = resultByCase.get(c.test_case_id);
    return {
      test_case_id: c.test_case_id,
      case_key: c.case_key,
      case_version: c.case_version,
      title: c.title,
      priority: c.priority,
      requirement_link: c.requirement_link,
      steps: c.steps,
      expected_result: c.expected_result,
      status: (result?.status ?? "untested") as ResultStatus | "untested",
      note: result?.note ?? "",
      recorded_at: result?.created_at ?? null,
      evidence: result ? (filesByResult.get(result.id) ?? []) : [],
    };
  });
  const summary: RunSummary = summarizeResults(
    rows.flatMap((r) => (r.status === "untested" ? [] : [{ status: r.status }])),
    cases.length,
  );
  const base =
    `caserra-${slugify(suiteName, `suite-${run.suite_id}`)}` +
    `-run-${run.id}-${slugify(run.name, "results")}`;

  if (format === "json") {
    return {
      filename: `${base}.json`,
      contentType: "application/json; charset=utf-8",
      body: JSON.stringify(
        {
          exported_at: new Date().toISOString(),
          run: { ...run, suite_name: suiteName },
          summary,
          results: rows,
        },
        null,
        2,
      ),
    };
  }

  return {
    filename: `${base}.csv`,
    contentType: "text/csv; charset=utf-8",
    body: toCsv(
      RUN_RESULTS_CSV_HEADER,
      rows.map((r) => [
        r.case_key,
        r.title,
        r.priority,
        r.requirement_link,
        numberedSteps(r.steps),
        r.expected_result,
        r.status,
        r.note,
        r.evidence.join("\n"),
        r.case_version,
        r.test_case_id,
      ]),
    ),
  };
}
