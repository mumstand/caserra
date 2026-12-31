import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import {
  caseIdFromTag,
  caseIdGrep,
  caseIdsInText,
  findTaggedSpecFiles,
} from "../caseTags.js";
import type { Db } from "../db.js";
import type { ParsedTest } from "../runner.js";
import { dropTestDb, openTestDb } from "./testDb.js";

// Playwright case ID tags (@CAS-12): parsing, matching rules, the spec
// file scan that scopes a run, and finishRun recording through tags.

let app: FastifyInstance;
let dir: string;
let db: Db;
let originalCwd: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "caserra-case-tags-test-"));
  // finishRun writes job logs under <cwd>/data/automation-logs.
  originalCwd = process.cwd();
  process.chdir(dir);
  process.env.CASERRA_UPLOADS_DIR = join(dir, "uploads");
  db = await openTestDb();
  const Fastify = (await import("fastify")).default;
  const multipart = (await import("@fastify/multipart")).default;
  const { registerRoutes } = await import("../routes.js");
  const { MAX_ATTACHMENT_BYTES } = await import("../uploads.js");
  app = Fastify();
  await app.register(multipart, { limits: { fileSize: MAX_ATTACHMENT_BYTES } });
  registerRoutes(app);
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await dropTestDb();
  process.chdir(originalCwd);
  rmSync(dir, { recursive: true, force: true });
});

function test_(
  title: string,
  caseIds: string[],
  status: ParsedTest["status"] = "passed",
  extra: Partial<ParsedTest> = {},
): ParsedTest {
  return {
    spec: "shop.spec.ts",
    title,
    caseIds,
    status,
    durationMs: 1,
    error: status === "failed" ? `${title} broke` : "",
    screenshotPaths: [],
    ...extra,
  };
}

describe("case ID tags", () => {
  it("reads only tags shaped like a case ID, in any letter case", () => {
    expect(caseIdFromTag("@CAS-12")).toBe("CAS-12");
    expect(caseIdFromTag("cas-12")).toBe("CAS-12");
    expect(caseIdFromTag("@smoke")).toBeNull();
    expect(caseIdFromTag("@C-1")).toBeNull();
    expect(caseIdFromTag("@CAS-12-retry")).toBeNull();
  });

  it("finds @IDs in text, but not inside longer words", () => {
    expect(caseIdsInText("checkout works @CAS-12 @smoke @cas-3, @CAS-12")).toEqual([
      "CAS-12",
      "CAS-3",
    ]);
    expect(caseIdsInText("mail me at qa@CAS-1x.com or @CAS-4_old or @CAS-5-b")).toEqual([]);
    expect(caseIdsInText("no tags here CAS-7")).toEqual([]);
  });

  it("builds a grep that ignores case and does not select longer IDs", () => {
    const re = new RegExp(caseIdGrep("CAS-1"));
    expect(re.test("chromium shop.spec.ts pays @CAS-1")).toBe(true);
    expect(re.test("chromium shop.spec.ts pays @cas-1 @smoke")).toBe(true);
    expect(re.test("chromium shop.spec.ts pays @CAS-12")).toBe(false);
    expect(re.test("chromium shop.spec.ts pays CAS-1")).toBe(false);
  });
});

describe("parsePlaywrightReport with tags", () => {
  it("collects IDs from spec tags, test titles and describe titles", async () => {
    const { parsePlaywrightReport } = await import("../runner.js");
    const parsed = parsePlaywrightReport({
      suites: [
        {
          title: "shop.spec.ts",
          file: "shop.spec.ts",
          specs: [
            {
              title: "pays by card @cas-2",
              file: "shop.spec.ts",
              tags: ["CAS-1", "smoke", "cas-2"],
              tests: [
                { projectName: "chromium", results: [{ status: "passed" }] },
                { projectName: "firefox", results: [{ status: "failed", error: { message: "x" } }] },
              ],
            },
          ],
          suites: [
            {
              title: "cart @CAS-3",
              file: "shop.spec.ts",
              specs: [
                {
                  title: "empties the cart",
                  file: "shop.spec.ts",
                  tests: [{ results: [{ status: "passed" }] }],
                },
              ],
            },
          ],
        },
      ],
    });
    expect(parsed.map((t) => [t.title, t.project, t.caseIds, t.status])).toEqual([
      ["pays by card @cas-2", "chromium", ["CAS-1", "CAS-2"], "passed"],
      ["pays by card @cas-2", "firefox", ["CAS-1", "CAS-2"], "failed"],
      ["empties the cart", "", ["CAS-3"], "passed"],
    ]);
  });
});

describe("mapReportToCases with tags", () => {
  const cases = [
    { id: 1, case_key: "CAS-1", automation_spec: "", automation_title: "" },
    { id: 2, case_key: "CAS-2", automation_spec: "", automation_title: "" },
    { id: 3, case_key: "CAS-3", automation_spec: "shop.spec.ts", automation_title: "linked test" },
    { id: 4, case_key: "OLD-9", automation_spec: "", automation_title: "" },
  ];

  it("records a test on every case it is tagged with", async () => {
    const { mapReportToCases } = await import("../runner.js");
    const { mapped, unmatched } = mapReportToCases(
      [test_("pays", ["CAS-1", "CAS-2"])],
      cases,
      { projectKey: "CAS" },
    );
    expect(mapped.map((m) => [m.testCaseId, m.status])).toEqual([
      [1, "passed"],
      [2, "passed"],
    ]);
    expect(unmatched).toEqual([]);
  });

  it("matches a moved case by its own ID even when its key is another project's", async () => {
    const { mapReportToCases } = await import("../runner.js");
    const { mapped } = mapReportToCases([test_("old", ["OLD-9"])], cases, { projectKey: "CAS" });
    expect(mapped.map((m) => m.testCaseId)).toEqual([4]);
  });

  it("falls back to the spec + title link when a test has no tag", async () => {
    const { mapReportToCases } = await import("../runner.js");
    const { mapped, missing } = mapReportToCases([test_("linked test", [])], cases, {
      projectKey: "CAS",
    });
    expect(mapped.map((m) => m.testCaseId)).toEqual([3]);
    expect(missing).toEqual([]);
  });

  it("records once when the tag and the link name the same case", async () => {
    const { mapReportToCases } = await import("../runner.js");
    const { mapped } = mapReportToCases(
      [test_("linked test", ["CAS-3"], "failed")],
      cases,
      { projectKey: "CAS" },
    );
    expect(mapped).toHaveLength(1);
    expect(mapped[0]).toMatchObject({ testCaseId: 3, status: "failed", note: "linked test broke" });
  });

  it("combines several tests on one case: any failure fails the case", async () => {
    const { mapReportToCases } = await import("../runner.js");
    const { mapped } = mapReportToCases(
      [
        test_("pays by card", ["CAS-1"], "passed"),
        test_("pays by voucher", ["CAS-1"], "failed"),
        test_("pays by cash", ["CAS-1"], "skipped"),
        test_("pays by card", ["CAS-1"], "failed", { project: "firefox" }),
      ],
      cases,
      { projectKey: "CAS" },
    );
    expect(mapped).toHaveLength(1);
    expect(mapped[0].status).toBe("failed");
    expect(mapped[0].tests).toHaveLength(4);
    expect(mapped[0].note).toBe(
      "shop.spec.ts › pays by voucher: pays by voucher broke\n" +
        "shop.spec.ts › pays by card [firefox]: pays by card broke",
    );
  });

  it("passes when tests pass or skip, and skips only when all skip", async () => {
    const { mapReportToCases } = await import("../runner.js");
    const passed = mapReportToCases(
      [test_("a", ["CAS-1"], "skipped"), test_("b", ["CAS-1"], "passed")],
      cases,
    ).mapped;
    expect(passed[0].status).toBe("passed");
    const skipped = mapReportToCases(
      [test_("a", ["CAS-1"], "skipped"), test_("b", ["CAS-1"], "skipped")],
      cases,
    ).mapped;
    expect(skipped[0].status).toBe("skipped");
  });

  it("reports unknown IDs of the run's project, and ignores other projects' IDs", async () => {
    const { mapReportToCases } = await import("../runner.js");
    const { mapped, unmatched, unknownTags } = mapReportToCases(
      [test_("typo", ["CAS-99"]), test_("other team", ["WEB-5"]), test_("both", ["CAS-98", "CAS-2"])],
      cases,
      { projectKey: "CAS" },
    );
    expect(mapped.map((m) => m.testCaseId)).toEqual([2]);
    expect(unmatched.map((t) => t.title)).toEqual(["typo", "other team"]);
    expect(unknownTags.map((u) => [u.caseId, u.test.title])).toEqual([
      ["CAS-99", "typo"],
      ["CAS-98", "both"],
    ]);
  });

  it("still records a tagged test whose spec + title link is ambiguous", async () => {
    const { mapReportToCases } = await import("../runner.js");
    const dupes = [
      { id: 10, case_key: "CAS-10", automation_spec: "shop.spec.ts", automation_title: "dup" },
      { id: 11, case_key: "CAS-11", automation_spec: "shop.spec.ts", automation_title: "dup" },
    ];
    const { mapped, ambiguous, unmatched } = mapReportToCases(
      [test_("dup", ["CAS-11"])],
      dupes,
      { projectKey: "CAS" },
    );
    expect(mapped.map((m) => m.testCaseId)).toEqual([11]);
    expect(ambiguous).toHaveLength(1);
    expect(unmatched).toEqual([]);
  });
});

describe("tagged spec files scope a run", () => {
  it("finds which spec files tag which case IDs", () => {
    const specs = mkdtempSync(join(tmpdir(), "caserra-tag-specs-"));
    try {
      mkdirSync(join(specs, "shop"), { recursive: true });
      mkdirSync(join(specs, "node_modules"), { recursive: true });
      writeFileSync(
        join(specs, "shop", "pay.spec.ts"),
        'test("pays @CAS-1", async () => {});\ntest("refunds", { tag: ["@cas-2", "@smoke"] }, async () => {});\n',
      );
      writeFileSync(join(specs, "login.spec.ts"), 'test("logs in @CAS-12", async () => {});\n');
      writeFileSync(join(specs, "notes.md"), "@CAS-1 is mentioned in docs only\n");
      writeFileSync(join(specs, "node_modules", "x.spec.ts"), "@CAS-1\n");
      const found = findTaggedSpecFiles(specs, ["CAS-1", "CAS-2", "CAS-3"]);
      expect([...found.entries()]).toEqual([["shop/pay.spec.ts", ["CAS-1", "CAS-2"]]]);
      expect(findTaggedSpecFiles(specs, []).size).toBe(0);
    } finally {
      rmSync(specs, { recursive: true, force: true });
    }
  });

  it("adds tagged files and ID patterns to the Playwright arguments", async () => {
    const { scopedPlaywrightArgs } = await import("../runner.js");
    const args = scopedPlaywrightArgs(
      [{ id: 1, automation_spec: "login.spec.ts", automation_title: "logs in" }],
      { files: ["shop/pay.spec.ts", "login.spec.ts"], caseIds: ["CAS-2", "cas-1"] },
    );
    expect(args).toEqual([
      "test",
      "specs/login.spec.ts",
      "specs/shop/pay.spec.ts",
      "--grep",
      `logs in|${caseIdGrep("CAS-1")}|${caseIdGrep("CAS-2")}`,
    ]);
  });

  it("automationScope splits linked cases from tagged files", async () => {
    const { automationScope } = await import("../runner.js");
    const specs = mkdtempSync(join(tmpdir(), "caserra-tag-scope-"));
    try {
      writeFileSync(join(specs, "pay.spec.ts"), 'test("pays @CAS-2", async () => {});\n');
      const scope = automationScope(
        [
          { id: 1, case_key: "CAS-1", automation_spec: "login.spec.ts", automation_title: "logs in" },
          { id: 2, case_key: "CAS-2", automation_spec: "", automation_title: "" },
        ],
        specs,
      );
      expect(scope.linked.map((c) => c.id)).toEqual([1]);
      expect([...scope.tagged.entries()]).toEqual([["pay.spec.ts", ["CAS-2"]]]);
    } finally {
      rmSync(specs, { recursive: true, force: true });
    }
  });
});

describe("finishRun records results through tags", () => {
  // Job ids far from other test files' ids: job artifact folders live in
  // the shared apps/automation/test-results directory.
  let nextJobId = 910_000;

  async function setupSuite(name: string, key: string) {
    const project = JSON.parse(
      (await app.inject({ method: "POST", url: "/api/projects", payload: { name, key } })).body,
    );
    const suite = JSON.parse(
      (await app.inject({
        method: "POST",
        url: `/api/projects/${project.id}/suites`,
        payload: { name: `${name} suite` },
      })).body,
    );
    const make = async (title: string, link: Record<string, string> = {}) =>
      JSON.parse(
        (await app.inject({
          method: "POST",
          url: `/api/suites/${suite.id}/cases`,
          payload: { title, steps: [], ...link },
        })).body,
      ) as { id: number; case_key: string };
    return { suiteId: suite.id as number, make };
  }

  async function createJob(suiteId: number) {
    const { snapshotRunCases } = await import("../runCases.js");
    const { id: runId } = (await db.get<{ id: number }>(
      "INSERT INTO runs (suite_id, name) VALUES ($1, 'Tag job run') RETURNING id",
      [suiteId],
    ))!;
    await snapshotRunCases(db, runId, suiteId);
    const jobId = nextJobId++;
    await db.run(
      "INSERT INTO automation_runs (id, suite_id, run_id, status) VALUES ($1, $2, $3, 'in_progress')",
      [jobId, suiteId, runId],
    );
    return { runId, jobId };
  }

  it("records tagged tests, combines them, and counts unknown IDs", async () => {
    const { suiteId, make } = await setupSuite("Tag shop", "TAG");
    const pay = await make("Pay by card");
    const refund = await make("Refund");
    const manual = await make("Manual only");
    const linked = await make("Linked", {
      automation_spec: "shop.spec.ts",
      automation_title: "linked test",
    });
    expect([pay.case_key, refund.case_key]).toEqual(["TAG-1", "TAG-2"]);

    const { finishRun, jobArtifactsDir } = await import("../runner.js");
    const job = await createJob(suiteId);
    mkdirSync(jobArtifactsDir(job.jobId), { recursive: true });
    try {
      writeFileSync(
        join(jobArtifactsDir(job.jobId), "report.json"),
        JSON.stringify({
          suites: [
            {
              title: "shop.spec.ts",
              file: "shop.spec.ts",
              specs: [
                {
                  title: "pays @TAG-1",
                  file: "shop.spec.ts",
                  tags: ["TAG-1"],
                  tests: [{ results: [{ status: "passed" }] }],
                },
                {
                  title: "refunds part",
                  file: "shop.spec.ts",
                  tags: ["tag-2", "smoke"],
                  tests: [{ results: [{ status: "passed" }] }],
                },
                {
                  title: "refunds all",
                  file: "shop.spec.ts",
                  tags: ["TAG-2"],
                  tests: [{ results: [{ status: "failed", error: { message: "no refund\nstack" } }] }],
                },
                {
                  title: "typo",
                  file: "shop.spec.ts",
                  tags: ["TAG-404"],
                  tests: [{ results: [{ status: "passed" }] }],
                },
                {
                  title: "linked test",
                  file: "shop.spec.ts",
                  tests: [{ results: [{ status: "passed" }] }],
                },
              ],
            },
          ],
        }),
      );
      await finishRun(db, job.jobId, job.runId, 1);

      const row = (await db.get<{
        status: string;
        mapped_count: number;
        unmatched_count: number;
        missing_count: number;
        unknown_tag_count: number;
      }>("SELECT * FROM automation_runs WHERE id = $1", [job.jobId]))!;
      expect(row).toMatchObject({
        status: "completed",
        mapped_count: 3,
        unmatched_count: 1,
        missing_count: 0,
        unknown_tag_count: 1,
      });
      const results = await db.all<{ test_case_id: number; status: string; note: string }>(
        "SELECT test_case_id, status, note FROM results WHERE run_id = $1 ORDER BY test_case_id",
        [job.runId],
      );
      expect(results).toEqual([
        { test_case_id: pay.id, status: "passed", note: "" },
        {
          test_case_id: refund.id,
          status: "failed",
          note: "shop.spec.ts › refunds all: no refund",
        },
        { test_case_id: linked.id, status: "passed", note: "" },
      ]);
      expect(results.some((r) => r.test_case_id === manual.id)).toBe(false);

      const log = readFileSync(join(dir, "data", "automation-logs", `${job.jobId}.log`), "utf-8");
      expect(log).toContain("@TAG-404 on shop.spec.ts › typo is not a case in this run");
      expect(log).toContain("1 tagged case ID(s) not in this run (TAG-404)");

      const detail = JSON.parse(
        (await app.inject({ method: "GET", url: `/api/runs/${job.runId}` })).body,
      );
      expect(detail.automation.unknown_tag_count).toBe(1);
    } finally {
      rmSync(jobArtifactsDir(job.jobId), { recursive: true, force: true });
    }
  });
});

describe("automation-scope endpoint", () => {
  it("lists linked cases with their IDs, and 404s for a missing suite", async () => {
    const project = JSON.parse(
      (await app.inject({ method: "POST", url: "/api/projects", payload: { name: "Scope", key: "SCO" } }))
        .body,
    );
    const suite = JSON.parse(
      (await app.inject({
        method: "POST",
        url: `/api/projects/${project.id}/suites`,
        payload: { name: "Scope suite" },
      })).body,
    );
    await app.inject({
      method: "POST",
      url: `/api/suites/${suite.id}/cases`,
      payload: { title: "Linked", steps: [], automation_spec: "demo.spec.ts", automation_title: "x" },
    });
    await app.inject({
      method: "POST",
      url: `/api/suites/${suite.id}/cases`,
      payload: { title: "Manual", steps: [] },
    });
    const res = await app.inject({ method: "GET", url: `/api/suites/${suite.id}/automation-scope` });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.linked).toEqual([
      expect.objectContaining({ case_key: "SCO-1", automation_spec: "demo.spec.ts", automation_title: "x" }),
    ]);
    // No spec in apps/automation/specs tags SCO-* IDs.
    expect(body.tagged).toEqual([]);
    expect(body.tagged_case_keys).toEqual([]);

    const missing = await app.inject({ method: "GET", url: "/api/suites/999999/automation-scope" });
    expect(missing.statusCode).toBe(404);
  });
});
