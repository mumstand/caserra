import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import type { DatabaseSync } from "node:sqlite";
import { mapReportToCases, parsePlaywrightReport } from "../runner.js";

// The API reads CASERRA_DB when getDb() first runs, so point it at a
// throwaway file before importing the routes module.
let app: FastifyInstance;
let dir: string;
let db: DatabaseSync;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "caserra-m4-test-"));
  process.env.CASERRA_DB = join(dir, "test.db");
  const Fastify = (await import("fastify")).default;
  const { registerRoutes } = await import("../routes.js");
  const dbModule = await import("../db.js");
  db = dbModule.getDb();
  app = Fastify();
  registerRoutes(app);
  await app.ready();
});

afterAll(async () => {
  await app.close();
  const { closeDb } = await import("../db.js");
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

async function createProject(name: string) {
  const res = await app.inject({ method: "POST", url: "/api/projects", payload: { name } });
  expect(res.statusCode).toBe(201);
  return JSON.parse(res.body) as { id: number };
}

async function createSuite(projectId: number, name: string) {
  const res = await app.inject({
    method: "POST",
    url: `/api/projects/${projectId}/suites`,
    payload: { name },
  });
  expect(res.statusCode).toBe(201);
  return JSON.parse(res.body) as { id: number };
}

async function createCase(suiteId: number, input: Record<string, unknown>) {
  const res = await app.inject({
    method: "POST",
    url: `/api/suites/${suiteId}/cases`,
    payload: input,
  });
  expect(res.statusCode).toBe(201);
  return JSON.parse(res.body) as { id: number };
}

// Small Playwright JSON report fixture: two passed, one failed (with an
// error and a screenshot attachment), one skipped, one test nested in a
// sub-suite.
const REPORT_FIXTURE = {
  suites: [
    {
      title: "demo.spec.ts",
      file: "/x/demo.spec.ts",
      specs: [
        {
          title: "first passes",
          file: "/x/demo.spec.ts",
          tests: [{ results: [{ status: "passed", duration: 12 }] }],
        },
        {
          title: "second fails",
          file: "/x/demo.spec.ts",
          tests: [
            {
              results: [
                {
                  status: "failed",
                  duration: 34,
                  error: { message: "boom\nat line 2" },
                  attachments: [
                    {
                      name: "screenshot",
                      contentType: "image/png",
                      path: "/tmp/shot.png",
                    },
                  ],
                },
              ],
            },
          ],
        },
        {
          title: "third skipped",
          file: "/x/demo.spec.ts",
          tests: [{ results: [{ status: "skipped", duration: 0 }] }],
        },
      ],
      suites: [
        {
          title: "nested describe",
          file: "/x/demo.spec.ts",
          specs: [
            {
              title: "nested passes",
              file: "/x/demo.spec.ts",
              tests: [{ results: [{ status: "passed", duration: 5 }] }],
            },
          ],
          suites: [],
        },
      ],
    },
  ],
};

describe("parsePlaywrightReport", () => {
  it("flattens suites, keeps basenames, and maps statuses and errors", () => {
    const parsed = parsePlaywrightReport(REPORT_FIXTURE);
    expect(parsed).toHaveLength(4);
    expect(parsed.map((p) => [p.title, p.status])).toEqual([
      ["first passes", "passed"],
      ["second fails", "failed"],
      ["third skipped", "skipped"],
      ["nested passes", "passed"],
    ]);
    expect(parsed.every((p) => p.spec === "demo.spec.ts")).toBe(true);
    const failed = parsed.find((p) => p.title === "second fails");
    expect(failed?.error).toBe("boom");
    expect(failed?.screenshotPaths).toEqual(["/tmp/shot.png"]);
    expect(parsed.find((p) => p.title === "first passes")?.error).toBe("");
  });

  it("returns an empty list for a report without suites", () => {
    expect(parsePlaywrightReport({})).toEqual([]);
    expect(parsePlaywrightReport(null)).toEqual([]);
  });
});

describe("mapReportToCases", () => {
  it("matches on (spec, title), and reports unmatched and missing", () => {
    const parsed = parsePlaywrightReport(REPORT_FIXTURE);
    const cases = [
      { id: 1, automation_spec: "demo.spec.ts", automation_title: "first passes" },
      { id: 2, automation_spec: "demo.spec.ts", automation_title: "second fails" },
      { id: 3, automation_spec: "demo.spec.ts", automation_title: "never ran" },
      { id: 4, automation_spec: "", automation_title: "" },
    ];
    const { mapped, unmatched, missing } = mapReportToCases(parsed, cases);
    expect(mapped.map((m) => [m.testCaseId, m.status])).toEqual([
      [1, "passed"],
      [2, "failed"],
    ]);
    expect(mapped.find((m) => m.testCaseId === 2)?.note).toBe("boom");
    expect(unmatched.map((u) => u.title).sort()).toEqual([
      "nested passes",
      "third skipped",
    ]);
    expect(missing.map((m) => m.id)).toEqual([3]);
  });
});

describe("automation-run endpoints", () => {
  it("returns 404 for a missing suite", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/suites/99999/automation-run",
    });
    expect(res.statusCode).toBe(404);
  });

  it("returns 409 while a run is in progress, and lists automation runs", async () => {
    const project = await createProject("Automation 409 project");
    const suite = await createSuite(project.id, "Automation 409 suite");
    await createCase(suite.id, {
      title: "Linked case",
      steps: [],
      automation_spec: "demo.spec.ts",
      automation_title: "first passes",
    });
    // Drive the in-progress state through the automation_runs row directly
    // so no real browser is spawned.
    const { lastInsertRowid: runId } = db
      .prepare("INSERT INTO runs (suite_id, name) VALUES (?, 'Busy run')")
      .run(suite.id);
    db.prepare(
      "INSERT INTO automation_runs (suite_id, run_id, status) VALUES (?, ?, 'in_progress')",
    ).run(suite.id, Number(runId));
    try {
      const conflict = await app.inject({
        method: "POST",
        url: `/api/suites/${suite.id}/automation-run`,
      });
      expect(conflict.statusCode).toBe(409);

      const list = await app.inject({
        method: "GET",
        url: `/api/suites/${suite.id}/automation-runs`,
      });
      expect(list.statusCode).toBe(200);
      const rows = JSON.parse(list.body) as { status: string }[];
      expect(rows).toHaveLength(1);
      expect(rows[0].status).toBe("in_progress");

      const missing = await app.inject({
        method: "GET",
        url: "/api/automation-runs/99999",
      });
      expect(missing.statusCode).toBe(404);
    } finally {
      db.prepare("DELETE FROM automation_runs WHERE suite_id = ?").run(suite.id);
    }
  });

  it("accepts automation fields on create and PATCH", async () => {
    const project = await createProject("Automation fields project");
    const suite = await createSuite(project.id, "Automation fields suite");
    const created = await createCase(suite.id, {
      title: "Field case",
      steps: [],
      automation_spec: "demo.spec.ts",
      automation_title: "first passes",
    });
    const get = await app.inject({ method: "GET", url: `/api/cases/${created.id}` });
    const fetched = JSON.parse(get.body) as {
      automation_spec: string;
      automation_title: string;
    };
    expect(fetched.automation_spec).toBe("demo.spec.ts");
    expect(fetched.automation_title).toBe("first passes");

    const patched = await app.inject({
      method: "PATCH",
      url: `/api/cases/${created.id}`,
      payload: { automation_title: "renamed test" },
    });
    expect(patched.statusCode).toBe(200);
    const updated = JSON.parse(patched.body) as {
      automation_spec: string;
      automation_title: string;
    };
    expect(updated.automation_spec).toBe("demo.spec.ts");
    expect(updated.automation_title).toBe("renamed test");
  });
});
