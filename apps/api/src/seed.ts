import { getDb } from "./db.js";
import { snapshotRunCases } from "./runCases.js";
import { allocateCaseKey } from "./caseKeys.js";

const DEMO_CASES = [
  {
    title: "Login with valid credentials",
    description: "A user signs in with the demo account and reaches the dashboard.",
    priority: "high",
    preconditions: "A demo user account exists.",
    steps: [
      "Open the login page",
      "Enter the demo email and password",
      "Click Sign in",
    ],
    expected_result: "The dashboard loads and the user name is shown.",
    requirement_link: "DEMO-101",
    automation_spec: "demo.spec.ts",
    automation_title: "demo page has the expected title",
  },
  {
    title: "Login with wrong password shows an error",
    description: "A failed sign-in explains itself instead of failing silently.",
    priority: "high",
    preconditions: "A demo user account exists.",
    steps: [
      "Open the login page",
      "Enter the demo email and a wrong password",
      "Click Sign in",
    ],
    expected_result: "An error message appears and the user stays on the login page.",
    requirement_link: "DEMO-102",
    automation_spec: "demo.spec.ts",
    automation_title: "demo page heading is visible",
  },
  {
    title: "Create a new test case",
    description: "A tester adds a case to a suite from the web UI.",
    priority: "medium",
    preconditions: "The demo project and its smoke suite exist.",
    steps: [
      "Open the suite",
      "Click New test case",
      "Fill in the title and one step",
      "Save",
    ],
    expected_result: "The case appears in the suite list.",
    requirement_link: "DEMO-103",
    automation_spec: "",
    automation_title: "",
  },
  {
    title: "Run summary counts results",
    description: "A finished run reports how many cases passed, failed, were blocked, or were skipped.",
    priority: "low",
    preconditions: "A run exists for the smoke suite.",
    steps: [
      "Start a run for the suite",
      "Record a result for each case",
      "Open the run",
    ],
    expected_result: "The run shows passed, failed, blocked, and skipped counts.",
    requirement_link: "DEMO-104",
    automation_spec: "",
    automation_title: "",
  },
] as const;

const DEMO_RESULTS: { caseIndex: number; status: string; note: string }[] = [
  { caseIndex: 0, status: "passed", note: "" },
  { caseIndex: 1, status: "passed", note: "" },
  { caseIndex: 2, status: "failed", note: "Save button did not respond on first click." },
  { caseIndex: 3, status: "skipped", note: "Counts were checked by hand instead." },
];

function main(): void {
  const db = getDb();
  const existing = db.prepare("SELECT COUNT(*) AS n FROM projects").get() as { n: number };
  if (existing.n > 0) {
    console.log("Database already has projects; skipping seed.");
    return;
  }

  const { lastInsertRowid: projectId } = db
    .prepare("INSERT INTO projects (name, description, key) VALUES (?, ?, ?)")
    .run(
      "Caserra Demo",
      "Example project that ships with Caserra so you can click through the app on day one.",
      "CAS",
    );
  const { lastInsertRowid: suiteId } = db
    .prepare("INSERT INTO suites (project_id, name, description) VALUES (?, ?, ?)")
    .run(projectId, "Smoke suite", "Core smoke checks for the demo project.");

  const caseIds: number[] = [];
  for (let i = 0; i < DEMO_CASES.length; i++) {
    const c = DEMO_CASES[i];
    const { lastInsertRowid } = db
      .prepare(
        `INSERT INTO test_cases
           (suite_id, case_key, title, description, priority, preconditions, steps,
            expected_result, requirement_link, automation_spec, automation_title, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        suiteId,
        allocateCaseKey(db, Number(suiteId)),
        c.title,
        c.description,
        c.priority,
        c.preconditions,
        JSON.stringify(c.steps),
        c.expected_result,
        c.requirement_link,
        c.automation_spec,
        c.automation_title,
        i + 1,
      );
    caseIds.push(Number(lastInsertRowid));
  }

  const { lastInsertRowid: runId } = db
    .prepare("INSERT INTO runs (suite_id, name, status, completed_at) VALUES (?, ?, 'completed', datetime('now'))")
    .run(suiteId, "Smoke run #1");
  snapshotRunCases(db, Number(runId), Number(suiteId));
  for (const r of DEMO_RESULTS) {
    db.prepare("INSERT INTO results (run_id, test_case_id, status, note) VALUES (?, ?, ?, ?)").run(
      runId,
      caseIds[r.caseIndex],
      r.status,
      r.note,
    );
  }

  console.log(
    `Seeded project ${projectId} (Caserra Demo), suite ${suiteId} (Smoke suite), ` +
      `${caseIds.length} test cases, and run ${runId} (Smoke run #1).`,
  );
}

main();
