import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { FastifyInstance } from "fastify";
import { closeDb, type Db, type Queries } from "../db.js";
import { startAutomationRun } from "../runner.js";
import { dropTestDb, openTestDb } from "./testDb.js";

// With PostgreSQL several requests can be inside the API at once. These
// tests hold a transaction open on purpose, so the overlap happens every
// time instead of by luck.
let app: FastifyInstance;
let db: Db;
let dir: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "caserra-concurrency-test-"));
  process.env.CASERRA_UPLOADS_DIR = join(dir, "uploads");
  db = await openTestDb();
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
  await dropTestDb();
  rmSync(dir, { recursive: true, force: true });
});

async function send(method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: object) {
  const res = await app.inject({ method, url, payload });
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : undefined };
}

async function setup(name: string) {
  const project = (await send("POST", "/api/projects", { name })).body;
  const suite = (await send("POST", `/api/projects/${project.id}/suites`, { name })).body;
  return { projectId: project.id as number, suiteId: suite.id as number };
}

/** Start `request` while `change` is made but not committed, then commit. */
async function whileUncommitted<T>(
  change: (tx: Queries) => Promise<unknown>,
  request: () => Promise<T>,
): Promise<T> {
  let pending!: Promise<T>;
  await db.tx(async (tx) => {
    await change(tx);
    pending = request();
    await sleep(150); // long enough for the request to reach the lock
  });
  return pending;
}

describe("completed runs stay unchanged (FR-13)", () => {
  async function runWithEvidence(name: string) {
    const { suiteId } = await setup(name);
    const c = (await send("POST", `/api/suites/${suiteId}/cases`, { title: "Case" })).body;
    const run = (await send("POST", `/api/suites/${suiteId}/runs`, { name })).body;
    const result = (
      await send("POST", `/api/runs/${run.id}/results`, { test_case_id: c.id, status: "failed" })
    ).body;
    return { runId: run.id as number, caseId: c.id as number, resultId: result.id as number };
  }

  const complete = (runId: number) => (tx: Queries) =>
    tx.run("UPDATE runs SET status = 'completed', completed_at = now() WHERE id = $1", [runId]);

  it("refuses a result that arrives while the run is being completed", async () => {
    const { runId, caseId } = await runWithEvidence("Late result");
    const late = await whileUncommitted(complete(runId), () =>
      send("POST", `/api/runs/${runId}/results`, { test_case_id: caseId, status: "passed" }),
    );
    expect(late.status).toBe(409);
    expect((await send("GET", `/api/runs/${runId}`)).body.summary).toMatchObject({
      passed: 0,
      failed: 1,
    });
  });

  it("refuses to delete evidence while the run is being completed", async () => {
    const { runId, resultId } = await runWithEvidence("Late delete");
    const upload = await app.inject({
      method: "POST",
      url: `/api/results/${resultId}/attachments`,
      headers: { "content-type": "multipart/form-data; boundary=b" },
      payload:
        '--b\r\nContent-Disposition: form-data; name="file"; filename="proof.txt"\r\n' +
        "Content-Type: text/plain\r\n\r\nevidence\r\n--b--\r\n",
    });
    const attachmentId = JSON.parse(upload.body).id as number;
    const late = await whileUncommitted(complete(runId), () =>
      send("DELETE", `/api/attachments/${attachmentId}`),
    );
    expect(late.status).toBe(409);
    const download = await app.inject({
      method: "GET",
      url: `/api/attachments/${attachmentId}/download`,
    });
    expect(download.body).toBe("evidence");
  });

  it("completing twice at once succeeds and keeps one completion time", async () => {
    const { runId } = await runWithEvidence("Double complete");
    const answers = await Promise.all(
      [1, 2, 3].map(() => send("PATCH", `/api/runs/${runId}`, { status: "completed" })),
    );
    expect(answers.map((a) => a.status)).toEqual([200, 200, 200]);
    expect(new Set(answers.map((a) => a.body.completed_at)).size).toBe(1);
  });
});

describe("one automation job at a time (FR-22)", () => {
  it("refuses a start that overlaps another one, and leaves no run behind", async () => {
    const { suiteId } = await setup("Automation");
    let otherRunId = 0;
    const second = await whileUncommitted(
      async (tx) => {
        const run = await tx.get<{ id: number }>(
          "INSERT INTO runs (suite_id, name) VALUES ($1, 'First start') RETURNING id",
          [suiteId],
        );
        otherRunId = run!.id;
        await tx.run("INSERT INTO automation_runs (suite_id, run_id) VALUES ($1, $2)", [
          suiteId,
          otherRunId,
        ]);
      },
      () => startAutomationRun(db, suiteId),
    );
    expect(second).toBeNull();
    const runs = (await send("GET", `/api/suites/${suiteId}/runs`)).body as { id: number }[];
    expect(runs.map((r) => r.id)).toEqual([otherRunId]);
  });
});

describe("authoring at the same time", () => {
  it("gives parallel new cases their own ID and place in the suite", async () => {
    const { suiteId } = await setup("Parallel cases");
    const made = await Promise.all(
      Array.from({ length: 25 }, (_, i) =>
        send("POST", `/api/suites/${suiteId}/cases`, { title: `Case ${i}` }),
      ),
    );
    expect(made.every((m) => m.status === 201)).toBe(true);
    const numbers = (list: number[]) => [...list].sort((a, b) => a - b);
    const expected = Array.from({ length: 25 }, (_, i) => i + 1);
    expect(numbers(made.map((m) => m.body.sort_order))).toEqual(expected);
    expect(numbers(made.map((m) => Number(m.body.case_key.split("-")[1])))).toEqual(expected);
  });

  it("lets only one of several parallel cases take an automation link", async () => {
    const { suiteId } = await setup("Parallel links");
    const link = { title: "x", automation_spec: "a.spec.ts", automation_title: "t" };
    const made = await Promise.all(
      Array.from({ length: 10 }, () => send("POST", `/api/suites/${suiteId}/cases`, link)),
    );
    expect(made.map((m) => m.status).sort()).toEqual([201, ...Array(9).fill(409)]);
  });

  it("answers 409 when two projects ask for the same key together", async () => {
    const made = await Promise.all(
      [1, 2].map(() => send("POST", "/api/projects", { name: "Twin", key: "TWIN" })),
    );
    expect(made.map((m) => m.status).sort()).toEqual([201, 409]);
  });
});

describe("requests PostgreSQL would reject", () => {
  it("answers 404 for IDs that are not integers", async () => {
    for (const id of ["abc", "1.5", "99999999999"]) {
      expect((await send("GET", `/api/cases/${id}`)).status, id).toBe(404);
      expect((await send("GET", `/api/runs/${id}`)).status, id).toBe(404);
    }
  });
});

// Last on purpose: it closes the database.
describe("GET /health", () => {
  it("is 200 with a database and 503 without one", async () => {
    expect(await send("GET", "/health")).toEqual({ status: 200, body: { ok: true } });
    await closeDb();
    expect((await send("GET", "/health")).status).toBe(503);
  });
});
