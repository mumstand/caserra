import type { DatabaseSync } from "node:sqlite";

/**
 * A run's own copy of its test cases, taken when the run is created
 * (migration 005). Run pages, summaries, result recording and automation
 * mapping all read this copy, so editing, moving or archiving a case
 * later never rewrites a past run.
 */
export interface RunCaseRow {
  id: number;
  run_id: number;
  test_case_id: number;
  /** The case's readable ID, such as "CHK-12" (migration 007). */
  case_key: string;
  case_version: number;
  title: string;
  description: string;
  priority: string;
  preconditions: string;
  steps: string;
  expected_result: string;
  requirement_link: string;
  automation_spec: string;
  automation_title: string;
  sort_order: number;
}

/** Copy every active (not archived) case of the suite into the run. */
export function snapshotRunCases(db: DatabaseSync, runId: number, suiteId: number): number {
  const { changes } = db
    .prepare(
      `INSERT OR IGNORE INTO run_cases
         (run_id, test_case_id, case_key, case_version, title, description, priority,
          preconditions, steps, expected_result, requirement_link, automation_spec,
          automation_title, sort_order)
       SELECT ?, id, case_key, version, title, description, priority, preconditions,
              steps, expected_result, requirement_link, automation_spec, automation_title,
              sort_order
         FROM test_cases
        WHERE suite_id = ? AND archived_at IS NULL`,
    )
    .run(runId, suiteId);
  return Number(changes);
}

/** Create a run and its case snapshot in one transaction. */
export function createRunWithSnapshot(
  db: DatabaseSync,
  suiteId: number,
  name: string,
): number {
  db.exec("BEGIN");
  try {
    const { lastInsertRowid } = db
      .prepare("INSERT INTO runs (suite_id, name) VALUES (?, ?)")
      .run(suiteId, name);
    const runId = Number(lastInsertRowid);
    snapshotRunCases(db, runId, suiteId);
    db.exec("COMMIT");
    return runId;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

export function listRunCases(db: DatabaseSync, runId: number): RunCaseRow[] {
  return db
    .prepare("SELECT * FROM run_cases WHERE run_id = ? ORDER BY sort_order, id")
    .all(runId) as unknown as RunCaseRow[];
}

export function runHasCase(db: DatabaseSync, runId: number, testCaseId: number): boolean {
  return (
    db
      .prepare("SELECT 1 FROM run_cases WHERE run_id = ? AND test_case_id = ?")
      .get(runId, testCaseId) !== undefined
  );
}

export function parseRunCaseSteps(row: RunCaseRow) {
  let steps: string[] = [];
  try {
    const parsed: unknown = JSON.parse(row.steps);
    if (Array.isArray(parsed)) steps = parsed.filter((s): s is string => typeof s === "string");
  } catch {
    steps = [];
  }
  const { steps: _raw, ...rest } = row;
  return { ...rest, steps };
}
