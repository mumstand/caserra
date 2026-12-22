import { closeDb, openDb, type Queries } from "./db.js";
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

async function seed(tx: Queries): Promise<string> {
  const existing = await tx.get("SELECT 1 FROM projects LIMIT 1");
  if (existing) return "Database already has projects; skipping seed.";

  const project = await tx.get<{ id: number }>(
    "INSERT INTO projects (name, description, key) VALUES ($1, $2, $3) RETURNING id",
    [
      "Caserra Demo",
      "Example project that ships with Caserra so you can click through the app on day one.",
      "CAS",
    ],
  );
  const suite = await tx.get<{ id: number }>(
    "INSERT INTO suites (project_id, name, description) VALUES ($1, $2, $3) RETURNING id",
    [project!.id, "Smoke suite", "Core smoke checks for the demo project."],
  );
  const suiteId = suite!.id;

  const caseIds: number[] = [];
  for (const [i, c] of DEMO_CASES.entries()) {
    const row = await tx.get<{ id: number }>(
      `INSERT INTO test_cases
         (suite_id, case_key, title, description, priority, preconditions, steps,
          expected_result, requirement_link, automation_spec, automation_title, sort_order)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
      [
        suiteId,
        await allocateCaseKey(tx, suiteId),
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
      ],
    );
    caseIds.push(row!.id);
  }

  const run = await tx.get<{ id: number }>(
    `INSERT INTO runs (suite_id, name, status, completed_at)
     VALUES ($1, $2, 'completed', now()) RETURNING id`,
    [suiteId, "Smoke run #1"],
  );
  await snapshotRunCases(tx, run!.id, suiteId);
  for (const r of DEMO_RESULTS) {
    await tx.run(
      "INSERT INTO results (run_id, test_case_id, status, note) VALUES ($1, $2, $3, $4)",
      [run!.id, caseIds[r.caseIndex], r.status, r.note],
    );
  }

  return (
    `Seeded project ${project!.id} (Caserra Demo), suite ${suiteId} (Smoke suite), ` +
    `${caseIds.length} test cases, and run ${run!.id} (Smoke run #1).`
  );
}

try {
  const db = await openDb();
  // One transaction: a seed that stops halfway leaves nothing behind.
  console.log(await db.tx(seed));
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
} finally {
  await closeDb();
}
