import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";

// Run history and result notes. The API reads CASERRA_DB when getDb()
// first runs, so point it at a throwaway file before importing routes.
let app: FastifyInstance;
let dir: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "caserra-runs-test-"));
  process.env.CASERRA_DB = join(dir, "test.db");
  process.env.CASERRA_UPLOADS_DIR = join(dir, "uploads");
  const Fastify = (await import("fastify")).default;
  const multipart = (await import("@fastify/multipart")).default;
  const { registerRoutes } = await import("../routes.js");
  app = Fastify();
  await app.register(multipart);
  registerRoutes(app);
  await app.ready();
});

afterAll(async () => {
  await app.close();
  const { closeDb } = await import("../db.js");
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

interface RunCase {
  test_case_id: number;
  title: string;
  steps: string[];
  expected_result: string;
  case_version: number;
}
interface RunDetail {
  summary: { total: number; passed: number; failed: number; untested: number };
  cases: RunCase[];
  results: { id: number; test_case_id: number; status: string; note: string; attachment_count: number }[];
}

async function post(url: string, payload: Record<string, unknown>) {
  return app.inject({ method: "POST", url, payload });
}

async function setup(title = "History") {
  const project = JSON.parse((await post("/api/projects", { name: `${title} project` })).body);
  const suite = JSON.parse(
    (await post(`/api/projects/${project.id}/suites`, { name: `${title} suite` })).body,
  );
  return { projectId: project.id as number, suiteId: suite.id as number };
}

async function createCase(suiteId: number, input: Record<string, unknown>) {
  const res = await post(`/api/suites/${suiteId}/cases`, { steps: [], ...input });
  expect(res.statusCode).toBe(201);
  return JSON.parse(res.body) as { id: number; version: number };
}

async function startRun(suiteId: number, name = "Run") {
  const res = await post(`/api/suites/${suiteId}/runs`, { name });
  expect(res.statusCode).toBe(201);
  return JSON.parse(res.body) as { id: number };
}

async function getRun(runId: number) {
  const res = await app.inject({ method: "GET", url: `/api/runs/${runId}` });
  expect(res.statusCode).toBe(200);
  return JSON.parse(res.body) as RunDetail;
}

async function record(runId: number, body: Record<string, unknown>) {
  return post(`/api/runs/${runId}/results`, body);
}

describe("result notes", () => {
  it("keeps the saved note when only the status changes", async () => {
    const { suiteId } = await setup("Notes keep");
    const c = await createCase(suiteId, { title: "Checkout" });
    const run = await startRun(suiteId);

    const first = await record(run.id, {
      test_case_id: c.id,
      status: "failed",
      note: "TimeoutError: locator.click waited 30s",
    });
    expect(first.statusCode).toBe(201);

    const retest = await record(run.id, { test_case_id: c.id, status: "passed" });
    expect(retest.statusCode).toBe(201);
    const result = JSON.parse(retest.body) as { status: string; note: string };
    expect(result.status).toBe("passed");
    expect(result.note).toBe("TimeoutError: locator.click waited 30s");
  });

  it("replaces the note when one is sent, and clears it with an empty string", async () => {
    const { suiteId } = await setup("Notes replace");
    const c = await createCase(suiteId, { title: "Login" });
    const run = await startRun(suiteId);
    await record(run.id, { test_case_id: c.id, status: "failed", note: "first" });

    const edited = await record(run.id, { test_case_id: c.id, status: "failed", note: "second" });
    expect(JSON.parse(edited.body).note).toBe("second");

    const cleared = await record(run.id, { test_case_id: c.id, status: "failed", note: "" });
    expect(JSON.parse(cleared.body).note).toBe("");
  });

  it("starts a result with an empty note when none is sent", async () => {
    const { suiteId } = await setup("Notes empty");
    const c = await createCase(suiteId, { title: "Search" });
    const run = await startRun(suiteId);
    const res = await record(run.id, { test_case_id: c.id, status: "passed" });
    expect(JSON.parse(res.body).note).toBe("");
  });

  it("rejects a note that is not a string", async () => {
    const { suiteId } = await setup("Notes type");
    const c = await createCase(suiteId, { title: "Profile" });
    const run = await startRun(suiteId);
    const res = await record(run.id, { test_case_id: c.id, status: "passed", note: { a: 1 } });
    expect(res.statusCode).toBe(400);
  });
});

describe("run history", () => {
  it("snapshots the suite's cases when the run starts", async () => {
    const { suiteId } = await setup("Snapshot");
    await createCase(suiteId, { title: "One", steps: ["Open"], expected_result: "Opens" });
    await createCase(suiteId, { title: "Two" });
    const run = await startRun(suiteId);
    const detail = await getRun(run.id);
    expect(detail.cases.map((c) => c.title)).toEqual(["One", "Two"]);
    expect(detail.cases[0].steps).toEqual(["Open"]);
    expect(detail.summary.total).toBe(2);
    expect(detail.summary.untested).toBe(2);
  });

  it("editing a case does not change past runs, and raises its version", async () => {
    const { suiteId } = await setup("Edit");
    const c = await createCase(suiteId, {
      title: "Old title",
      steps: ["Old step"],
      expected_result: "Old expected",
    });
    expect(c.version).toBe(1);
    const run = await startRun(suiteId);

    const patched = await app.inject({
      method: "PATCH",
      url: `/api/cases/${c.id}`,
      payload: { title: "New title", steps: ["New step"], expected_result: "New expected" },
    });
    expect(patched.statusCode).toBe(200);
    expect(JSON.parse(patched.body).version).toBe(2);

    const old = await getRun(run.id);
    expect(old.cases[0]).toMatchObject({
      test_case_id: c.id,
      title: "Old title",
      steps: ["Old step"],
      expected_result: "Old expected",
      case_version: 1,
    });

    const next = await getRun((await startRun(suiteId, "Next")).id);
    expect(next.cases[0]).toMatchObject({ title: "New title", case_version: 2 });
  });

  it("deleting a case keeps its results and evidence in past runs", async () => {
    const { suiteId } = await setup("Delete");
    const c = await createCase(suiteId, { title: "Doomed" });
    const keep = await createCase(suiteId, { title: "Kept" });
    const run = await startRun(suiteId);
    const res = await record(run.id, { test_case_id: c.id, status: "failed", note: "bug 42" });
    const resultId = JSON.parse(res.body).id as number;

    const upload = await app.inject({
      method: "POST",
      url: `/api/results/${resultId}/attachments`,
      headers: { "content-type": "multipart/form-data; boundary=b" },
      payload:
        '--b\r\nContent-Disposition: form-data; name="file"; filename="proof.txt"\r\n' +
        "Content-Type: text/plain\r\n\r\nevidence\r\n--b--\r\n",
    });
    expect(upload.statusCode).toBe(201);
    const attachmentId = JSON.parse(upload.body).id as number;

    const del = await app.inject({ method: "DELETE", url: `/api/cases/${c.id}` });
    expect(del.statusCode).toBe(204);

    // Gone from the suite and from the case API...
    const list = JSON.parse(
      (await app.inject({ method: "GET", url: `/api/suites/${suiteId}/cases` })).body,
    ) as { id: number }[];
    expect(list.map((x) => x.id)).toEqual([keep.id]);
    expect((await app.inject({ method: "GET", url: `/api/cases/${c.id}` })).statusCode).toBe(404);

    // ...but the past run still has the case, its result and its evidence.
    const detail = await getRun(run.id);
    expect(detail.cases.map((x) => x.title)).toEqual(["Doomed", "Kept"]);
    expect(detail.results).toHaveLength(1);
    expect(detail.results[0]).toMatchObject({ status: "failed", note: "bug 42", attachment_count: 1 });
    expect(detail.summary).toMatchObject({ total: 2, failed: 1, untested: 1 });
    const download = await app.inject({
      method: "GET",
      url: `/api/attachments/${attachmentId}/download`,
    });
    expect(download.statusCode).toBe(200);
    expect(download.body).toBe("evidence");

    // New runs no longer include it, and it cannot be edited or deleted again.
    const next = await getRun((await startRun(suiteId, "After delete")).id);
    expect(next.cases.map((x) => x.title)).toEqual(["Kept"]);
    const patch = await app.inject({
      method: "PATCH",
      url: `/api/cases/${c.id}`,
      payload: { title: "Back?" },
    });
    expect(patch.statusCode).toBe(404);
    expect((await app.inject({ method: "DELETE", url: `/api/cases/${c.id}` })).statusCode).toBe(404);
  });

  it("moving a case keeps it in the old run and the summary never goes negative", async () => {
    const { projectId, suiteId } = await setup("Move");
    const other = JSON.parse(
      (await post(`/api/projects/${projectId}/suites`, { name: "Other suite" })).body,
    ) as { id: number };
    const a = await createCase(suiteId, { title: "A" });
    const b = await createCase(suiteId, { title: "B" });
    const run = await startRun(suiteId);
    await record(run.id, { test_case_id: a.id, status: "passed" });
    await record(run.id, { test_case_id: b.id, status: "passed" });

    const moved = await post(`/api/cases/${b.id}/move`, { suite_id: other.id });
    expect(moved.statusCode).toBe(200);

    const detail = await getRun(run.id);
    expect(detail.summary).toMatchObject({ total: 2, passed: 2, untested: 0 });

    // The moved case can still be recorded in the run it was part of.
    const again = await record(run.id, { test_case_id: b.id, status: "failed" });
    expect(again.statusCode).toBe(201);
  });

  it("rejects results for a case that was not in the suite when the run started", async () => {
    const { suiteId } = await setup("Late case");
    await createCase(suiteId, { title: "Early" });
    const run = await startRun(suiteId);
    const late = await createCase(suiteId, { title: "Late" });
    const res = await record(run.id, { test_case_id: late.id, status: "passed" });
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).error).toContain("not part of this run");
    expect((await getRun(run.id)).summary.total).toBe(1);
  });

  it("reorders around archived cases", async () => {
    const { suiteId } = await setup("Reorder");
    const first = await createCase(suiteId, { title: "First" });
    const middle = await createCase(suiteId, { title: "Middle" });
    const last = await createCase(suiteId, { title: "Last" });
    await app.inject({ method: "DELETE", url: `/api/cases/${middle.id}` });
    const res = await post(`/api/cases/${last.id}/reorder`, { direction: "up" });
    expect(res.statusCode).toBe(200);
    const titles = (
      JSON.parse(
        (await app.inject({ method: "GET", url: `/api/suites/${suiteId}/cases` })).body,
      ) as { id: number; title: string }[]
    ).map((c) => c.title);
    expect(titles).toEqual(["Last", "First"]);
  });
});
