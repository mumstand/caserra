import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import type { Db } from "../db.js";
import { dropTestDb, openTestDb } from "./testDb.js";

// Regression tests for the architecture QA review (21 Dec 2026):
// ARCH-01 per-job artifacts, ARCH-03 setup failure lock, ARCH-04/05
// job-level evidence/mapping status, ARCH-06 schema constraints,
// ARCH-07 batch attachment loading.
let app: FastifyInstance;
let dir: string;
let db: Db;
let originalCwd: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "caserra-arch-review-test-"));
  // The runner writes job logs under <cwd>/data/automation-logs. Run from
  // a fresh temp directory so these tests never depend on, or write into,
  // a developer's real data folder (AT-08 used to pass only where that
  // folder already existed).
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

async function post(url: string, payload: Record<string, unknown>) {
  return app.inject({ method: "POST", url, payload });
}

async function setupLinkedSuite(name: string) {
  const project = JSON.parse((await post("/api/projects", { name: `${name} project` })).body);
  const suite = JSON.parse(
    (await post(`/api/projects/${project.id}/suites`, { name: `${name} suite` })).body,
  );
  const testCase = JSON.parse(
    (await post(`/api/suites/${suite.id}/cases`, {
      title: "Linked case",
      steps: [],
      automation_spec: "demo.spec.ts",
      automation_title: "sample test",
    })).body,
  );
  return { suiteId: suite.id as number, caseId: testCase.id as number };
}

/** Create run + snapshot + job rows the way startAutomationRun does. */
async function createJob(suiteId: number) {
  const { snapshotRunCases } = await import("../runCases.js");
  const { id: runId } = (await db.get<{ id: number }>(
    "INSERT INTO runs (suite_id, name) VALUES ($1, 'Job run') RETURNING id",
    [suiteId],
  ))!;
  await snapshotRunCases(db, runId, suiteId);
  const { id: jobId } = (await db.get<{ id: number }>(
    "INSERT INTO automation_runs (suite_id, run_id, status) VALUES ($1, $2, 'in_progress') RETURNING id",
    [suiteId, runId],
  ))!;
  return { runId, jobId };
}

function reportJson(title: string, status: string) {
  return JSON.stringify({
    suites: [
      {
        title: "demo.spec.ts",
        file: "demo.spec.ts",
        specs: [
          {
            title,
            file: "demo.spec.ts",
            tests: [{ results: [{ status, duration: 1 }] }],
          },
        ],
        suites: [],
      },
    ],
  });
}

async function jobRow(jobId: number) {
  return (await db.get<{
    status: string;
    error: string;
    mapped_count: number;
    missing_count: number;
    unmatched_count: number;
    evidence_error: string;
  }>(
    "SELECT * FROM automation_runs WHERE id = $1",
    [jobId],
  ))!;
}

describe("ARCH-01: per-job artifacts", () => {
  it("a job without its own report fails and inherits nothing (AT-01)", async () => {
    const { suiteId } = await setupLinkedSuite("Stale");
    const { finishRun, jobArtifactsDir, automationDir } = await import("../runner.js");

    // Job A succeeds with a report in its own directory.
    const a = await createJob(suiteId);
    mkdirSync(jobArtifactsDir(a.jobId), { recursive: true });
    writeFileSync(join(jobArtifactsDir(a.jobId), "report.json"), reportJson("sample test", "passed"));
    await finishRun(db, a.jobId, a.runId, 0);
    expect((await jobRow(a.jobId)).status).toBe("completed");
    expect((await jobRow(a.jobId)).mapped_count).toBe(1);

    // A stale report also sits in the old shared location.
    const shared = join(automationDir(), "test-results", "report.json");
    mkdirSync(join(automationDir(), "test-results"), { recursive: true });
    writeFileSync(shared, reportJson("sample test", "passed"));

    // Job B exits non-zero without writing its own report.
    const b = await createJob(suiteId);
    mkdirSync(jobArtifactsDir(b.jobId), { recursive: true });
    await finishRun(db, b.jobId, b.runId, 1);
    const jobB = await jobRow(b.jobId);
    expect(jobB.status).toBe("failed");
    expect(jobB.mapped_count).toBe(0);
    const results = await db.all("SELECT * FROM results WHERE run_id = $1", [b.runId]);
    expect(results).toHaveLength(0);

    rmSync(jobArtifactsDir(a.jobId), { recursive: true, force: true });
    rmSync(jobArtifactsDir(b.jobId), { recursive: true, force: true });
    rmSync(shared, { force: true });
  });

  it("a failed test with a fresh report completes as a result (AT-02)", async () => {
    const { suiteId } = await setupLinkedSuite("Fresh fail");
    const { finishRun, jobArtifactsDir } = await import("../runner.js");
    const job = await createJob(suiteId);
    mkdirSync(jobArtifactsDir(job.jobId), { recursive: true });
    writeFileSync(join(jobArtifactsDir(job.jobId), "report.json"), reportJson("sample test", "failed"));
    await finishRun(db, job.jobId, job.runId, 1);
    expect((await jobRow(job.jobId)).status).toBe("completed");
    const detail = JSON.parse(
      (await app.inject({ method: "GET", url: `/api/runs/${job.runId}` })).body,
    );
    expect(detail.summary).toMatchObject({ passed: 0, failed: 1 });
    expect(detail.automation.mapped_count).toBe(1);
    rmSync(jobArtifactsDir(job.jobId), { recursive: true, force: true });
  });
});

describe("ARCH-04/05: job-level status", () => {
  it("no matches: counts stored, case stays untested (AT-08)", async () => {
    const { suiteId } = await setupLinkedSuite("No match");
    const { finishRun, jobArtifactsDir, getAutomationLogTail } = await import("../runner.js");
    const job = await createJob(suiteId);
    mkdirSync(jobArtifactsDir(job.jobId), { recursive: true });
    writeFileSync(join(jobArtifactsDir(job.jobId), "report.json"), reportJson("other title", "passed"));
    await finishRun(db, job.jobId, job.runId, 0);
    const row = await jobRow(job.jobId);
    expect(row.status).toBe("completed");
    expect(row.mapped_count).toBe(0);
    expect(row.unmatched_count).toBe(1);
    expect(row.missing_count).toBe(1);
    expect(getAutomationLogTail(job.jobId, 5)).toContain("0 result(s) recorded");
    const detail = JSON.parse(
      (await app.inject({ method: "GET", url: `/api/runs/${job.runId}` })).body,
    );
    expect(detail.summary.untested).toBe(1);
    rmSync(jobArtifactsDir(job.jobId), { recursive: true, force: true });
  });

  it("job log failure is visible, results kept (AT-08b)", async () => {
    const { suiteId } = await setupLinkedSuite("Log fail");
    const { finishRun, jobArtifactsDir } = await import("../runner.js");
    const job = await createJob(suiteId);
    mkdirSync(jobArtifactsDir(job.jobId), { recursive: true });
    writeFileSync(join(jobArtifactsDir(job.jobId), "report.json"), reportJson("sample test", "passed"));
    // A file where the log directory should be makes the summary append fail.
    const workDir = mkdtempSync(join(tmpdir(), "caserra-cwd-"));
    mkdirSync(join(workDir, "data"), { recursive: true });
    writeFileSync(join(workDir, "data", "automation-logs"), "blocker");
    const previousCwd = process.cwd();
    process.chdir(workDir);
    try {
      await finishRun(db, job.jobId, job.runId, 0);
    } finally {
      process.chdir(previousCwd);
      rmSync(workDir, { recursive: true, force: true });
    }
    const row = await jobRow(job.jobId);
    expect(row.status).toBe("completed");
    expect(row.mapped_count).toBe(1);
    expect(row.evidence_error).toContain("job log");
    const detail = JSON.parse(
      (await app.inject({ method: "GET", url: `/api/runs/${job.runId}` })).body,
    );
    expect(detail.summary.passed).toBe(1);
    rmSync(jobArtifactsDir(job.jobId), { recursive: true, force: true });
  });

  it("evidence storage failure is visible, results kept (AT-07)", async () => {
    const { suiteId } = await setupLinkedSuite("Evidence fail");
    const { finishRun, jobArtifactsDir } = await import("../runner.js");
    const job = await createJob(suiteId);
    mkdirSync(jobArtifactsDir(job.jobId), { recursive: true });
    writeFileSync(join(jobArtifactsDir(job.jobId), "report.json"), reportJson("sample test", "passed"));
    const blocker = join(dir, "uploads-blocker");
    writeFileSync(blocker, "not a directory");
    process.env.CASERRA_UPLOADS_DIR = join(blocker, "uploads");
    try {
      await finishRun(db, job.jobId, job.runId, 0);
    } finally {
      process.env.CASERRA_UPLOADS_DIR = join(dir, "uploads");
    }
    const row = await jobRow(job.jobId);
    expect(row.status).toBe("completed");
    expect(row.mapped_count).toBe(1);
    expect(row.evidence_error).toContain("playwright-stdout.log");
    const detail = JSON.parse(
      (await app.inject({ method: "GET", url: `/api/runs/${job.runId}` })).body,
    );
    expect(detail.summary.passed).toBe(1);
    expect(detail.automation.evidence_error).not.toBe("");
    rmSync(jobArtifactsDir(job.jobId), { recursive: true, force: true });
  });
});

describe("ARCH-03: setup failure does not wedge the runner", () => {
  it("log directory failure fails the job and releases the lock (AT-06)", async () => {
    const { suiteId } = await setupLinkedSuite("Setup fail");
    const { startAutomationRun, isAutomationRunning } = await import("../runner.js");
    const workDir = mkdtempSync(join(tmpdir(), "caserra-cwd-"));
    mkdirSync(join(workDir, "data"), { recursive: true });
    writeFileSync(join(workDir, "data", "automation-logs"), "blocker");
    const previousCwd = process.cwd();
    process.chdir(workDir);
    try {
      const { automationRunId, runId } = (await startAutomationRun(db, suiteId))!;
      expect((await jobRow(automationRunId)).status).toBe("failed");
      expect((await jobRow(automationRunId)).error).toContain("prepare automation storage");
      const run = (await db.get<{
        status: string;
      }>(
        "SELECT status FROM runs WHERE id = $1",
        [runId],
      ))!;
      expect(run.status).toBe("completed");
      expect(await isAutomationRunning(db)).toBe(false);
    } finally {
      process.chdir(previousCwd);
      rmSync(workDir, { recursive: true, force: true });
    }
  });
});

describe("ARCH-06: schema constraints", () => {
  it("rejects orphan/duplicate jobs and results outside the snapshot (AT-12)", async () => {
    const { suiteId, caseId } = await setupLinkedSuite("Schema");
    const job = await createJob(suiteId);
    const insertJob =
      "INSERT INTO automation_runs (suite_id, run_id, status) VALUES ($1, $2, 'failed')";
    await expect(db.run(insertJob, [suiteId, null])).rejects.toThrow(/not-null/);
    await expect(db.run(insertJob, [suiteId, job.runId])).rejects.toThrow(/unique/);
    // A case created after the run started is not in its snapshot.
    const late = JSON.parse(
      (await post(`/api/suites/${suiteId}/cases`, { title: "Late case", steps: [] })).body,
    );
    await expect(
      db.run("INSERT INTO results (run_id, test_case_id, status) VALUES ($1, $2, 'passed')", [
        job.runId,
        late.id,
      ]),
    ).rejects.toThrow(/foreign key/);
    // The snapshot case itself is accepted.
    await db.run(
      "INSERT INTO results (run_id, test_case_id, status) VALUES ($1, $2, 'passed')",
      [job.runId, caseId],
    );
  });
});

describe("ARCH-07: batch attachment loading", () => {
  it("returns all run attachments in one request (AT-13)", async () => {
    const { suiteId, caseId } = await setupLinkedSuite("Batch");
    const run = JSON.parse((await post(`/api/suites/${suiteId}/runs`, { name: "Batch run" })).body);
    const result = JSON.parse(
      (await post(`/api/runs/${run.id}/results`, {
        test_case_id: caseId,
        status: "failed",
        note: "x",
      })).body,
    );
    const boundary = "----caserra-batch";
    for (const name of ["a.txt", "b.txt"]) {
      const body = Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: text/plain\r\n\r\n`,
        ),
        Buffer.from(name),
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]);
      const res = await app.inject({
        method: "POST",
        url: `/api/results/${result.id}/attachments`,
        payload: body,
        headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
      });
      expect(res.statusCode).toBe(201);
    }
    const batch = await app.inject({ method: "GET", url: `/api/runs/${run.id}/attachments` });
    expect(batch.statusCode).toBe(200);
    const rows = JSON.parse(batch.body) as { filename: string }[];
    expect(rows.map((r) => r.filename)).toEqual(["a.txt", "b.txt"]);
    expect(existsSync(join(dir, "uploads"))).toBe(true);
  });
});
