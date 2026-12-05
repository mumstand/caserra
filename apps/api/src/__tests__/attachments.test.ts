import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";

// The API reads CASERRA_DB and CASERRA_UPLOADS_DIR when getDb() first runs,
// so point both at throwaway directories before importing the routes module.
let app: FastifyInstance;
let dir: string;
let uploadsDir: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "caserra-m3-test-"));
  uploadsDir = join(dir, "uploads");
  process.env.CASERRA_DB = join(dir, "test.db");
  process.env.CASERRA_UPLOADS_DIR = uploadsDir;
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
  const { closeDb } = await import("../db.js");
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

function multipartBody(
  boundary: string,
  files: { name: string; filename: string; contentType: string; content: Buffer }[],
  fields: { name: string; value: string }[] = [],
): Buffer {
  const parts: Buffer[] = [];
  for (const f of fields) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${f.name}"\r\n\r\n${f.value}\r\n`,
      ),
    );
  }
  for (const f of files) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${f.name}"; filename="${f.filename}"\r\nContent-Type: ${f.contentType}\r\n\r\n`,
      ),
    );
    parts.push(f.content);
    parts.push(Buffer.from("\r\n"));
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return Buffer.concat(parts);
}

async function setupRun(): Promise<{ runId: number; caseId: number; resultId: number }> {
  const project = await app.inject({
    method: "POST",
    url: "/api/projects",
    payload: { name: "Evidence project" },
  });
  const projectId = (JSON.parse(project.body) as { id: number }).id;
  const suite = await app.inject({
    method: "POST",
    url: `/api/projects/${projectId}/suites`,
    payload: { name: "Evidence suite" },
  });
  const suiteId = (JSON.parse(suite.body) as { id: number }).id;
  const testCase = await app.inject({
    method: "POST",
    url: `/api/suites/${suiteId}/cases`,
    payload: { title: "Failing case", steps: ["Do the thing"], expected_result: "It works" },
  });
  const caseId = (JSON.parse(testCase.body) as { id: number }).id;
  const run = await app.inject({
    method: "POST",
    url: `/api/suites/${suiteId}/runs`,
    payload: { name: "Evidence run" },
  });
  const runId = (JSON.parse(run.body) as { id: number }).id;
  const result = await app.inject({
    method: "POST",
    url: `/api/runs/${runId}/results`,
    payload: { test_case_id: caseId, status: "failed", note: "It did not work." },
  });
  expect(result.statusCode).toBe(201);
  const resultId = (JSON.parse(result.body) as { id: number }).id;
  return { runId, caseId, resultId };
}

async function upload(
  resultId: number,
  body: Buffer,
  boundary: string,
) {
  return app.inject({
    method: "POST",
    url: `/api/results/${resultId}/attachments`,
    payload: body,
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  });
}

describe("evidence attachments", () => {
  it("uploads a file, lists it, downloads the same bytes, then deletes it", async () => {
    const { runId, resultId } = await setupRun();
    const boundary = "----caserra-test-boundary";
    const content = Buffer.from("failure log line 1\nfailure log line 2\n");
    const res = await upload(
      resultId,
      multipartBody(boundary, [
        { name: "file", filename: "failure.log", contentType: "text/plain", content },
      ]),
      boundary,
    );
    expect(res.statusCode).toBe(201);
    const created = JSON.parse(res.body) as {
      id: number;
      result_id: number;
      filename: string;
      mime_type: string;
      size: number;
      stored_name?: string;
    };
    expect(created.result_id).toBe(resultId);
    expect(created.filename).toBe("failure.log");
    expect(created.mime_type).toBe("text/plain");
    expect(created.size).toBe(content.length);
    // The internal stored name must never leak in the API response.
    expect(created.stored_name).toBeUndefined();
    // Exactly one file landed on disk, under the configured uploads dir.
    expect(readdirSync(uploadsDir)).toHaveLength(1);

    const list = await app.inject({
      method: "GET",
      url: `/api/results/${resultId}/attachments`,
    });
    expect(list.statusCode).toBe(200);
    const items = JSON.parse(list.body) as { id: number; filename: string }[];
    expect(items).toHaveLength(1);
    expect(items[0].id).toBe(created.id);
    expect(items[0].filename).toBe("failure.log");

    const run = await app.inject({ method: "GET", url: `/api/runs/${runId}` });
    const runDetail = JSON.parse(run.body) as {
      results: { id: number; attachment_count: number }[];
    };
    expect(runDetail.results[0].attachment_count).toBe(1);

    const download = await app.inject({
      method: "GET",
      url: `/api/attachments/${created.id}/download`,
    });
    expect(download.statusCode).toBe(200);
    expect(download.headers["content-type"]).toBe("text/plain");
    expect(download.body).toBe(content.toString("utf-8"));

    const del = await app.inject({
      method: "DELETE",
      url: `/api/attachments/${created.id}`,
    });
    expect(del.statusCode).toBe(204);
    const after = await app.inject({
      method: "GET",
      url: `/api/results/${resultId}/attachments`,
    });
    expect(JSON.parse(after.body) as unknown[]).toHaveLength(0);
    expect(readdirSync(uploadsDir)).toHaveLength(0);
    const gone = await app.inject({
      method: "GET",
      url: `/api/attachments/${created.id}/download`,
    });
    expect(gone.statusCode).toBe(404);
  });

  it("returns 404 when uploading to a missing result", async () => {
    const boundary = "----caserra-test-boundary";
    const res = await upload(
      99999,
      multipartBody(boundary, [
        { name: "file", filename: "x.txt", contentType: "text/plain", content: Buffer.from("x") },
      ]),
      boundary,
    );
    expect(res.statusCode).toBe(404);
  });

  it("returns 400 when no file is uploaded", async () => {
    const { resultId } = await setupRun();
    const boundary = "----caserra-test-boundary";
    const res = await upload(
      resultId,
      multipartBody(boundary, [], [{ name: "note", value: "no file here" }]),
      boundary,
    );
    expect(res.statusCode).toBe(400);
  });

  it("returns 400 when more than one file is uploaded", async () => {
    const { resultId } = await setupRun();
    const boundary = "----caserra-test-boundary";
    const res = await upload(
      resultId,
      multipartBody(boundary, [
        { name: "file", filename: "a.txt", contentType: "text/plain", content: Buffer.from("a") },
        { name: "file", filename: "b.txt", contentType: "text/plain", content: Buffer.from("b") },
      ]),
      boundary,
    );
    expect(res.statusCode).toBe(400);
  });

  it("rejects files larger than 10 MB with 413 and stores nothing", async () => {
    const { resultId } = await setupRun();
    const boundary = "----caserra-test-boundary";
    const big = Buffer.alloc(10 * 1024 * 1024 + 1, "a");
    const res = await upload(
      resultId,
      multipartBody(boundary, [
        { name: "file", filename: "big.bin", contentType: "application/octet-stream", content: big },
      ]),
      boundary,
    );
    expect(res.statusCode).toBe(413);
    const list = await app.inject({
      method: "GET",
      url: `/api/results/${resultId}/attachments`,
    });
    expect(JSON.parse(list.body) as unknown[]).toHaveLength(0);
    expect(readdirSync(uploadsDir)).toHaveLength(0);
  });

  it("returns 404 for list/download/delete of a missing attachment", async () => {
    const list = await app.inject({ method: "GET", url: "/api/results/99999/attachments" });
    expect(list.statusCode).toBe(404);
    const download = await app.inject({
      method: "GET",
      url: "/api/attachments/99999/download",
    });
    expect(download.statusCode).toBe(404);
    const del = await app.inject({ method: "DELETE", url: "/api/attachments/99999" });
    expect(del.statusCode).toBe(404);
  });

  it("stores the uploaded file with a server-generated name, not the client name", async () => {
    const { resultId } = await setupRun();
    const boundary = "----caserra-test-boundary";
    const res = await upload(
      resultId,
      multipartBody(boundary, [
        {
          name: "file",
          filename: "../../evil.txt",
          contentType: "text/plain",
          content: Buffer.from("no traversal here"),
        },
      ]),
      boundary,
    );
    expect(res.statusCode).toBe(201);
    const stored = readdirSync(uploadsDir);
    expect(stored).toHaveLength(1);
    expect(stored[0]).not.toContain("..");
    expect(stored[0]).toContain("evil.txt");
    // The displayed name is the file's basename: busboy already strips the
    // directory parts from the client-supplied name before we see it.
    const list = await app.inject({
      method: "GET",
      url: `/api/results/${resultId}/attachments`,
    });
    const items = JSON.parse(list.body) as { filename: string }[];
    expect(items[0].filename).toBe("evil.txt");
    expect(existsSync(join(uploadsDir, "..", "evil.txt"))).toBe(false);
  });
});
