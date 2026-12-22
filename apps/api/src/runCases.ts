import type { Db, Queries } from "./db.js";

/**
 * A run's own copy of its test cases, taken when the run is
 * created. Run pages, summaries, result recording and automation
 * mapping all read this copy, so editing, moving or archiving a case
 * later never rewrites a past run.
 */
export interface RunCaseRow {
  id: number;
  run_id: number;
  test_case_id: number;
  /** The case's readable ID, such as "CHK-12". */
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
export async function snapshotRunCases(
  tx: Queries,
  runId: number,
  suiteId: number,
): Promise<number> {
  return tx.run(
    `INSERT INTO run_cases
       (run_id, test_case_id, case_key, case_version, title, description, priority,
        preconditions, steps, expected_result, requirement_link, automation_spec,
        automation_title, sort_order)
     SELECT $1::int, id, case_key, version, title, description, priority, preconditions,
            steps, expected_result, requirement_link, automation_spec, automation_title,
            sort_order
       FROM test_cases
      WHERE suite_id = $2 AND archived_at IS NULL
      ORDER BY sort_order, id`,
    [runId, suiteId],
  );
}

/** Create a run and its case snapshot in one transaction. */
export async function createRunWithSnapshot(
  db: Db,
  suiteId: number,
  name: string,
): Promise<number> {
  return db.tx(async (tx) => {
    const run = await tx.get<{ id: number }>(
      "INSERT INTO runs (suite_id, name) VALUES ($1, $2) RETURNING id",
      [suiteId, name],
    );
    await snapshotRunCases(tx, run!.id, suiteId);
    return run!.id;
  });
}

export async function listRunCases(db: Queries, runId: number): Promise<RunCaseRow[]> {
  return db.all<RunCaseRow>(
    "SELECT * FROM run_cases WHERE run_id = $1 ORDER BY sort_order, id",
    [runId],
  );
}

export async function runHasCase(
  db: Queries,
  runId: number,
  testCaseId: number,
): Promise<boolean> {
  const row = await db.get("SELECT 1 FROM run_cases WHERE run_id = $1 AND test_case_id = $2", [
    runId,
    testCaseId,
  ]);
  return row !== undefined;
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
