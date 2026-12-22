import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import {
  attachmentDisposition,
  csvCell,
  numberedSteps,
  RUN_RESULTS_CSV_HEADER,
  slugify,
  SUITE_CASES_CSV_HEADER,
  toCsv,
} from "../export.js";

// ---- Pure CSV helpers ------------------------------------------------------

describe("CSV helpers", () => {
  it("quotes cells with commas, quotes and line breaks", () => {
    expect(csvCell("plain")).toBe("plain");
    expect(csvCell("a,b")).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell("line 1\nline 2")).toBe('"line 1\nline 2"');
    expect(csvCell(42)).toBe("42");
    expect(csvCell(null)).toBe("");
  });

  it("keeps text that looks like a formula as text", () => {
    expect(csvCell("=HYPERLINK(\"http://x\")")).toBe("\"'=HYPERLINK(\"\"http://x\"\")\"");
    expect(csvCell("+1")).toBe("'+1");
    expect(csvCell("-1")).toBe("'-1");
    expect(csvCell("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(csvCell("Login works")).toBe("Login works");
  });

  it("writes a BOM, a header row and CRLF line endings", () => {
    const csv = toCsv(["A", "B"], [["1", "x,y"]]);
    expect(csv).toBe('\uFEFFA,B\r\n1,"x,y"\r\n');
  });

  it("numbers steps in one cell", () => {
    expect(numberedSteps(["Open", "Sign in"])).toBe("1. Open\n2. Sign in");
    expect(numberedSteps([])).toBe("");
  });

  it("makes safe file names", () => {
    expect(slugify("Checkout regression!")).toBe("checkout-regression");
    expect(slugify("Pembayaran — Café")).toBe("pembayaran-cafe");
    expect(slugify("!!!", "suite-3")).toBe("suite-3");
    expect(attachmentDisposition('a "b"/c.csv')).toBe('attachment; filename="a__b__c.csv"');
  });
});

// ---- Endpoints ---------------------------------------------------------------

let app: FastifyInstance;
let dir: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "caserra-export-test-"));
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

async function post(url: string, payload: Record<string, unknown>) {
  return app.inject({ method: "POST", url, payload });
}

async function get(url: string) {
  return app.inject({ method: "GET", url });
}

async function setup(suiteName: string) {
  const project = JSON.parse((await post("/api/projects", { name: "Export project" })).body);
  const suite = JSON.parse(
    (await post(`/api/projects/${project.id}/suites`, { name: suiteName })).body,
  );
  return suite.id as number;
}

async function createCase(suiteId: number, input: Record<string, unknown>) {
  const res = await post(`/api/suites/${suiteId}/cases`, { steps: [], ...input });
  expect(res.statusCode).toBe(201);
  return JSON.parse(res.body) as { id: number; case_key: string };
}

/** Parse the CSV these exports write (quoted cells, CRLF rows, BOM). */
function parseCsv(text: string): string[][] {
  expect(text.startsWith("\uFEFF")).toBe(true);
  const body = text.slice(1);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (quoted) {
      if (ch === '"' && body[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\r" && body[i + 1] === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      i++;
    } else {
      cell += ch;
    }
  }
  return rows;
}

describe("GET /api/suites/:id/cases/export", () => {
  it("downloads active cases as CSV in suite order", async () => {
    const suiteId = await setup("Checkout regression");
    const first = await createCase(suiteId, {
      title: "Pay with card",
      priority: "high",
      preconditions: "Cart has 1 item",
      steps: ["Open checkout", 'Pay with "Visa", 4111'],
      expected_result: "Order is placed",
      requirement_link: "BOWP-101",
    });
    const archived = await createCase(suiteId, { title: "Old case" });
    await createCase(suiteId, { title: "=cmd|' /C calc'!A0" });
    await app.inject({ method: "DELETE", url: `/api/cases/${archived.id}` });

    const res = await get(`/api/suites/${suiteId}/cases/export`);
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("text/csv; charset=utf-8");
    expect(res.headers["content-disposition"]).toMatch(
      /^attachment; filename="caserra-checkout-regression-cases-\d{4}-\d{2}-\d{2}\.csv"$/,
    );

    const rows = parseCsv(res.body);
    expect(rows[0]).toEqual(SUITE_CASES_CSV_HEADER);
    expect(rows).toHaveLength(3); // header + 2 active cases, archived left out
    expect(rows[1].slice(0, 8)).toEqual([
      first.case_key,
      "Pay with card",
      "",
      "high",
      "Cart has 1 item",
      '1. Open checkout\n2. Pay with "Visa", 4111',
      "Order is placed",
      "BOWP-101",
    ]);
    expect(rows[2][1]).toBe("'=cmd|' /C calc'!A0");
    // The readable ID leads the row; the internal id is the last column.
    expect(first.case_key).toMatch(/^[A-Z][A-Z0-9]+-1$/);
    expect(rows[1][SUITE_CASES_CSV_HEADER.length - 1]).toBe(String(first.id));
  });

  it("downloads the same cases as JSON with steps as an array", async () => {
    const suiteId = await setup("JSON suite");
    await createCase(suiteId, { title: "=1+1", steps: ["One", "Two"] });
    const res = await get(`/api/suites/${suiteId}/cases/export?format=json`);
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("application/json; charset=utf-8");
    expect(res.headers["content-disposition"]).toMatch(/\.json"$/);
    const body = JSON.parse(res.body);
    expect(body.suite).toMatchObject({ id: suiteId, name: "JSON suite" });
    expect(body.cases).toHaveLength(1);
    // JSON keeps the text exactly; the formula guard is for spreadsheets only.
    expect(body.cases[0]).toMatchObject({ title: "=1+1", steps: ["One", "Two"], version: 1 });
    expect(body.cases[0].case_key).toMatch(/^[A-Z][A-Z0-9]+-1$/);
  });

  it("exports a header row only for an empty suite", async () => {
    const suiteId = await setup("Empty");
    const res = await get(`/api/suites/${suiteId}/cases/export`);
    expect(parseCsv(res.body)).toEqual([SUITE_CASES_CSV_HEADER]);
  });

  it("answers 400 for an unknown format and 404 for an unknown suite", async () => {
    const suiteId = await setup("Formats");
    const bad = await get(`/api/suites/${suiteId}/cases/export?format=xlsx`);
    expect(bad.statusCode).toBe(400);
    expect(JSON.parse(bad.body).error).toMatch(/csv or json/);
    const missing = await get("/api/suites/999999/cases/export");
    expect(missing.statusCode).toBe(404);
  });
});

describe("GET /api/runs/:id/export", () => {
  it("exports each case in the run with its status, note and evidence", async () => {
    const suiteId = await setup("Smoke");
    const login = await createCase(suiteId, { title: "Login", steps: ["Open", "Sign in"] });
    const search = await createCase(suiteId, { title: "Search" });
    const cart = await createCase(suiteId, { title: "Cart" });
    const run = JSON.parse((await post(`/api/suites/${suiteId}/runs`, { name: "Smoke #1" })).body);

    const failed = JSON.parse(
      (
        await post(`/api/runs/${run.id}/results`, {
          test_case_id: login.id,
          status: "failed",
          note: "Button stays disabled, see screenshot",
        })
      ).body,
    );
    await post(`/api/runs/${run.id}/results`, { test_case_id: search.id, status: "passed" });

    const boundary = "----caserra";
    const upload = await app.inject({
      method: "POST",
      url: `/api/results/${failed.id}/attachments`,
      headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
      payload:
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="login.txt"\r\n` +
        `Content-Type: text/plain\r\n\r\nerror log\r\n--${boundary}--\r\n`,
    });
    expect(upload.statusCode).toBe(201);

    // Edit a case after the run started: the export keeps the run's copy.
    await app.inject({ method: "PATCH", url: `/api/cases/${login.id}`, payload: { title: "Login v2" } });

    const res = await get(`/api/runs/${run.id}/export`);
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-disposition"]).toBe(
      `attachment; filename="caserra-smoke-run-${run.id}-smoke-1.csv"`,
    );
    const rows = parseCsv(res.body);
    expect(rows[0]).toEqual(RUN_RESULTS_CSV_HEADER);
    expect(rows.slice(1).map((r) => [r[0], r[1], r[6], r[7], r[8]])).toEqual([
      [login.case_key, "Login", "failed", "Button stays disabled, see screenshot", "login.txt"],
      [search.case_key, "Search", "passed", "", ""],
      [cart.case_key, "Cart", "untested", "", ""],
    ]);
    expect(rows[1][4]).toBe("1. Open\n2. Sign in");
    expect(rows[1][9]).toBe("1");
    expect(rows[1][10]).toBe(String(login.id));
  });

  it("exports JSON with the run summary", async () => {
    const suiteId = await setup("Summary");
    const a = await createCase(suiteId, { title: "A" });
    await createCase(suiteId, { title: "B" });
    const run = JSON.parse((await post(`/api/suites/${suiteId}/runs`, { name: "R" })).body);
    await post(`/api/runs/${run.id}/results`, { test_case_id: a.id, status: "blocked" });

    const res = await get(`/api/runs/${run.id}/export?format=json`);
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.run).toMatchObject({ id: run.id, name: "R", suite_name: "Summary" });
    expect(body.summary).toEqual({
      total: 2,
      passed: 0,
      failed: 0,
      blocked: 1,
      skipped: 0,
      untested: 1,
    });
    expect(body.results.map((r: { status: string }) => r.status)).toEqual(["blocked", "untested"]);
    expect(body.results[0]).toMatchObject({ test_case_id: a.id, case_key: a.case_key });
  });

  it("answers 404 for an unknown run and 400 for an unknown format", async () => {
    expect((await get("/api/runs/999999/export")).statusCode).toBe(404);
    const suiteId = await setup("Bad format");
    await createCase(suiteId, { title: "Any" });
    const run = JSON.parse((await post(`/api/suites/${suiteId}/runs`, { name: "R" })).body);
    expect((await get(`/api/runs/${run.id}/export?format=pdf`)).statusCode).toBe(400);
  });
});
