import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";

// Regression tests for the PRD v1.0 QA review (21 Dec 2026):
// FIND-01 completed runs are read-only, FIND-02 duplicate automation
// links, FIND-03 half-complete links, FIND-04 stale-run recovery, and
// suite-scoped automation execution.
let app: FastifyInstance;
let dir: string;
let db: import("node:sqlite").DatabaseSync;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "caserra-qa-review-test-"));
  process.env.CASERRA_DB = join(dir, "test.db");
  process.env.CASERRA_UPLOADS_DIR = join(dir, "uploads");
  const Fastify = (await import("fastify")).default;
  const multipart = (await import("@fastify/multipart")).default;
  const { registerRoutes } = await import("../routes.js");
  const { MAX_ATTACHMENT_BYTES } = await import("../uploads.js");
  const { getDb } = await import("../db.js");
  app = Fastify();
  await app.register(multipart, { limits: { fileSize: MAX_ATTACHMENT_BYTES } });
  registerRoutes(app);
  await app.ready();
  db = getDb();
});

afterAll(async () => {
  await app.close();
  const { closeDb } = await import("../db.js");
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

async function post(url: string, payload: Record<string, unknown>) {
  return app.inject({ method: "POST", url, payload });
}

async function setupSuite(name: string) {
  const project = JSON.parse((await post("/api/projects", { name: `${name} project` })).body);
  const suite = JSON.parse(
    (await post(`/api/projects/${project.id}/suites`, { name: `${name} suite` })).body,
  );
  return { projectId: project.id as number, suiteId: suite.id as number };
}

async function createCase(suiteId: number, input: Record<string, unknown>) {
  const res = await post(`/api/suites/${suiteId}/cases`, { steps: [], ...input });
  expect(res.statusCode).toBe(201);
  return JSON.parse(res.body) as { id: number };
}

function upload(resultId: number, content: string) {
  const boundary = "----caserra-test-boundary";
  const body = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="evidence.txt"\r\nContent-Type: text/plain\r\n\r\n`,
    ),
    Buffer.from(content),
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  return app.inject({
    method: "POST",
    url: `/api/results/${resultId}/attachments`,
    payload: body,
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  });
}

describe("FIND-01: completed runs are read-only", () => {
  it("rejects result, note, and evidence changes after completion (CAS-001..004)", async () => {
    const { suiteId } = await setupSuite("Lock");
    const c1 = await createCase(suiteId, { title: "Case one" });
    await createCase(suiteId, { title: "Case two" });
    const run = JSON.parse((await post(`/api/suites/${suiteId}/runs`, { name: "Lock run" })).body);
    const result = JSON.parse(
      (await post(`/api/runs/${run.id}/results`, {
        test_case_id: c1.id,
        status: "failed",
        note: "broken",
      })).body,
    );
    const attachment = JSON.parse((await upload(result.id, "evidence bytes")).body);

    const completed = await app.inject({
      method: "PATCH",
      url: `/api/runs/${run.id}`,
      payload: { status: "completed" },
    });
    expect(completed.statusCode).toBe(200);
    const completedAt = JSON.parse(completed.body).completed_at as string;
    expect(completedAt).toBeTruthy();

    // Result + note change refused, summary unchanged.
    const change = await post(`/api/runs/${run.id}/results`, {
      test_case_id: c1.id,
      status: "passed",
      note: "actually fine",
    });
    expect(change.statusCode).toBe(409);

    // Evidence add and delete refused; download still works.
    expect((await upload(result.id, "more")).statusCode).toBe(409);
    const del = await app.inject({ method: "DELETE", url: `/api/attachments/${attachment.id}` });
    expect(del.statusCode).toBe(409);
    const download = await app.inject({
      method: "GET",
      url: `/api/attachments/${attachment.id}/download`,
    });
    expect(download.statusCode).toBe(200);
    expect(download.body).toBe("evidence bytes");

    // Repeating completion keeps the first timestamp.
    const again = await app.inject({
      method: "PATCH",
      url: `/api/runs/${run.id}`,
      payload: { status: "completed" },
    });
    expect(again.statusCode).toBe(200);
    expect(JSON.parse(again.body).completed_at).toBe(completedAt);

    const detail = JSON.parse(
      (await app.inject({ method: "GET", url: `/api/runs/${run.id}` })).body,
    );
    expect(detail.summary).toMatchObject({ total: 2, passed: 0, failed: 1, untested: 1 });
    expect(detail.results[0].note).toBe("broken");
  });

  it("rejects starting a run on a suite with no active cases (CAS-013)", async () => {
    const { suiteId } = await setupSuite("Empty");
    const res = await post(`/api/suites/${suiteId}/runs`, { name: "Nope" });
    expect(res.statusCode).toBe(400);
  });
});

describe("FIND-02/03: automation link validation", () => {
  it("rejects half-complete links on create and PATCH (CAS-007)", async () => {
    const { suiteId } = await setupSuite("Half link");
    const specOnly = await post(`/api/suites/${suiteId}/cases`, {
      title: "Spec only",
      steps: [],
      automation_spec: "a.spec.ts",
      automation_title: "",
    });
    expect(specOnly.statusCode).toBe(400);
    const titleOnly = await post(`/api/suites/${suiteId}/cases`, {
      title: "Title only",
      steps: [],
      automation_spec: "  ",
      automation_title: "some test",
    });
    expect(titleOnly.statusCode).toBe(400);

    const linked = await createCase(suiteId, {
      title: "Linked",
      automation_spec: "a.spec.ts",
      automation_title: "some test",
    });
    const clearOne = await app.inject({
      method: "PATCH",
      url: `/api/cases/${linked.id}`,
      payload: { automation_title: "" },
    });
    expect(clearOne.statusCode).toBe(400);
    const clearBoth = await app.inject({
      method: "PATCH",
      url: `/api/cases/${linked.id}`,
      payload: { automation_spec: "", automation_title: "" },
    });
    expect(clearBoth.statusCode).toBe(200);
  });

  it("rejects a duplicate link in the same suite, allows it in another (CAS-005)", async () => {
    const { projectId, suiteId } = await setupSuite("Duplicate");
    await createCase(suiteId, {
      title: "First",
      automation_spec: "a.spec.ts",
      automation_title: "sample",
    });
    const dup = await post(`/api/suites/${suiteId}/cases`, {
      title: "Second",
      steps: [],
      automation_spec: " a.spec.ts ",
      automation_title: " sample ",
    });
    expect(dup.statusCode).toBe(409);

    const other = JSON.parse(
      (await post(`/api/projects/${projectId}/suites`, { name: "Other suite" })).body,
    );
    const moved = await createCase(other.id, { title: "Mover" });
    const patchDup = await app.inject({
      method: "PATCH",
      url: `/api/cases/${moved.id}`,
      payload: { automation_spec: "a.spec.ts", automation_title: "sample" },
    });
    expect(patchDup.statusCode).toBe(200);
    const moveDup = await post(`/api/cases/${moved.id}/move`, { suite_id: suiteId });
    expect(moveDup.statusCode).toBe(409);
  });

  it("mapper never picks a winner for legacy duplicates (CAS-006)", async () => {
    const { mapReportToCases } = await import("../runner.js");
    const parsed = [
      { spec: "a.spec.ts", title: "sample", status: "passed" as const, durationMs: 1, error: "", screenshotPaths: [] },
    ];
    const cases = [
      { id: 1, automation_spec: "a.spec.ts", automation_title: "sample" },
      { id: 2, automation_spec: "a.spec.ts", automation_title: "sample" },
    ];
    for (const order of [cases, [...cases].reverse()]) {
      const { mapped, ambiguous } = mapReportToCases(parsed, order);
      expect(mapped).toHaveLength(0);
      expect(ambiguous).toHaveLength(1);
    }
  });

  it("rejects spec paths that escape the specs folder", async () => {
    const { suiteId } = await setupSuite("Path");
    const res = await post(`/api/suites/${suiteId}/cases`, {
      title: "Escape",
      steps: [],
      automation_spec: "../evil.spec.ts",
      automation_title: "x",
    });
    expect(res.statusCode).toBe(400);
  });
});

describe("FIND-04: stale automation recovery", () => {
  it("closes the linked run too, and a second recovery changes nothing (CAS-009)", async () => {
    const { suiteId } = await setupSuite("Recovery");
    await createCase(suiteId, { title: "Case" });
    const run = JSON.parse((await post(`/api/suites/${suiteId}/runs`, { name: "Stale" })).body);
    db.prepare(
      "INSERT INTO automation_runs (suite_id, run_id, status) VALUES (?, ?, 'in_progress')",
    ).run(suiteId, run.id);

    const { markStaleAutomationRunsFailed } = await import("../runner.js");
    markStaleAutomationRunsFailed(db);
    const job = db
      .prepare("SELECT status, error, finished_at FROM automation_runs WHERE run_id = ?")
      .get(run.id) as { status: string; error: string; finished_at: string };
    const runRow = db.prepare("SELECT status, completed_at FROM runs WHERE id = ?").get(run.id) as {
      status: string;
      completed_at: string;
    };
    expect(job.status).toBe("failed");
    expect(job.error).toContain("restarted");
    expect(runRow.status).toBe("completed");
    expect(runRow.completed_at).toBeTruthy();

    markStaleAutomationRunsFailed(db);
    const job2 = db
      .prepare("SELECT finished_at FROM automation_runs WHERE run_id = ?")
      .get(run.id) as { finished_at: string };
    expect(job2.finished_at).toBe(job.finished_at);
  });
});

describe("suite-scoped automation execution", () => {
  it("builds Playwright args from only the linked files and titles (CAS-008)", async () => {
    const { scopedPlaywrightArgs } = await import("../runner.js");
    const args = scopedPlaywrightArgs([
      { id: 1, automation_spec: "login.spec.ts", automation_title: "logs in (happy path)" },
      { id: 2, automation_spec: "auth/login.spec.ts", automation_title: "logs in" },
      { id: 3, automation_spec: "login.spec.ts", automation_title: "logs out" },
    ]);
    expect(args).toEqual([
      "test",
      "specs/auth/login.spec.ts",
      "specs/login.spec.ts",
      "--grep",
      "logs in \\(happy path\\)|logs in|logs out",
    ]);
  });

  it("refuses to start automation with no linked cases", async () => {
    const { suiteId } = await setupSuite("Unlinked");
    await createCase(suiteId, { title: "Manual only" });
    const res = await app.inject({
      method: "POST",
      url: `/api/suites/${suiteId}/automation-run`,
    });
    expect(res.statusCode).toBe(400);
  });
});
