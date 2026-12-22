import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { deriveProjectKey, isValidProjectKey, uniqueProjectKey } from "../caseKeys.js";

// ---- Pure helpers -------------------------------------------------------------

describe("project keys", () => {
  it("derives a key from the project name", () => {
    expect(deriveProjectKey("Mobile Checkout")).toBe("MC");
    expect(deriveProjectKey("Checkout")).toBe("CHE");
    expect(deriveProjectKey("Supply Sync Integrator API v2")).toBe("SSIA");
    expect(deriveProjectKey("Pembayaran Café")).toBe("PC");
    expect(deriveProjectKey("2027 roadmap")).toBe("ROA");
    expect(deriveProjectKey("!!!")).toBe("PRJ");
    expect(deriveProjectKey("X")).toBe("PRJ");
  });

  it("adds a number when the key is taken", () => {
    expect(uniqueProjectKey("CHK", new Set())).toBe("CHK");
    expect(uniqueProjectKey("CHK", new Set(["CHK"]))).toBe("CHK2");
    expect(uniqueProjectKey("CHK", new Set(["CHK", "CHK2"]))).toBe("CHK3");
    expect(uniqueProjectKey("ABCDEFGHIJ", new Set(["ABCDEFGHIJ"]))).toBe("ABCDEFGHI2");
  });

  it("accepts 2 to 10 letters or digits starting with a letter", () => {
    expect(isValidProjectKey("CHK")).toBe(true);
    expect(isValidProjectKey("A1")).toBe(true);
    expect(isValidProjectKey("ABCDEFGHIJ")).toBe(true);
    expect(isValidProjectKey("A")).toBe(false);
    expect(isValidProjectKey("ABCDEFGHIJK")).toBe(false);
    expect(isValidProjectKey("1AB")).toBe(false);
    expect(isValidProjectKey("CH-K")).toBe(false);
    expect(isValidProjectKey("chk")).toBe(false);
  });
});

// ---- Endpoints ------------------------------------------------------------------

let app: FastifyInstance;
let dir: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "caserra-case-ids-test-"));
  process.env.CASERRA_DB = join(dir, "test.db");
  process.env.CASERRA_UPLOADS_DIR = join(dir, "uploads");
  const Fastify = (await import("fastify")).default;
  const { registerRoutes } = await import("../routes.js");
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

async function send(method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: unknown) {
  const res = await app.inject({ method, url, payload: payload as Record<string, unknown> });
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : undefined };
}

async function project(name: string, key?: string) {
  const res = await send("POST", "/api/projects", key === undefined ? { name } : { name, key });
  expect(res.status).toBe(201);
  return res.body as { id: number; key: string };
}

async function suite(projectId: number, name = "Suite") {
  const res = await send("POST", `/api/projects/${projectId}/suites`, { name });
  expect(res.status).toBe(201);
  return res.body.id as number;
}

async function testCase(suiteId: number, title: string, extra: Record<string, unknown> = {}) {
  const res = await send("POST", `/api/suites/${suiteId}/cases`, { title, ...extra });
  expect(res.status).toBe(201);
  return res.body as { id: number; case_key: string };
}

describe("POST /api/projects key", () => {
  it("derives a free key from the name when none is sent", async () => {
    const a = await project("Billing Portal");
    const b = await project("Billing Portal");
    expect(a.key).toBe("BP");
    expect(b.key).toBe("BP2");
  });

  it("takes a key the user chose, in upper case", async () => {
    const p = await project("Checkout", " chk ");
    expect(p.key).toBe("CHK");
    expect((await send("GET", `/api/projects/${p.id}`)).body.key).toBe("CHK");
  });

  it("refuses an invalid key with 400 and a used key with 409", async () => {
    const bad = await send("POST", "/api/projects", { name: "Bad", key: "1-A" });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatch(/2 to 10 letters or digits/);
    const notText = await send("POST", "/api/projects", { name: "Bad", key: 12 });
    expect(notText.status).toBe(400);
    await project("Owner", "TAKEN");
    const dup = await send("POST", "/api/projects", { name: "Other", key: "taken" });
    expect(dup.status).toBe(409);
    expect(dup.body.error).toMatch(/TAKEN is already used/);
  });
});

describe("test case IDs", () => {
  it("numbers cases per project, across its suites", async () => {
    const p = await project("Numbering", "NUM");
    const s1 = await suite(p.id, "One");
    const s2 = await suite(p.id, "Two");
    expect((await testCase(s1, "a")).case_key).toBe("NUM-1");
    expect((await testCase(s2, "b")).case_key).toBe("NUM-2");
    expect((await testCase(s1, "c")).case_key).toBe("NUM-3");
    const other = await project("Other numbering", "ONUM");
    expect((await testCase(await suite(other.id), "x")).case_key).toBe("ONUM-1");
    const list = (await send("GET", `/api/suites/${s1}/cases`)).body as { case_key: string }[];
    expect(list.map((c) => c.case_key)).toEqual(["NUM-1", "NUM-3"]);
  });

  it("keeps the ID through edit, reorder, move and never reuses an archived number", async () => {
    const p = await project("Stable", "STB");
    const other = await project("Elsewhere", "ELS");
    const s = await suite(p.id);
    const target = await suite(other.id);
    const first = await testCase(s, "first");
    const second = await testCase(s, "second");

    const edited = await send("PATCH", `/api/cases/${first.id}`, { title: "first v2" });
    expect(edited.body).toMatchObject({ case_key: "STB-1", version: 2 });

    const reordered = await send("POST", `/api/cases/${second.id}/reorder`, { direction: "up" });
    expect(reordered.body.case_key).toBe("STB-2");

    const moved = await send("POST", `/api/cases/${first.id}/move`, { suite_id: target });
    expect(moved.body).toMatchObject({ suite_id: target, case_key: "STB-1" });
    // The other project's own numbering is not affected by the moved case.
    expect((await testCase(target, "native")).case_key).toBe("ELS-1");

    expect((await send("DELETE", `/api/cases/${second.id}`)).status).toBe(204);
    expect((await testCase(s, "third")).case_key).toBe("STB-3");
  });

  it("finds a case by its ID, ignoring letter case", async () => {
    const p = await project("Lookup", "LKP");
    const s = await suite(p.id);
    const c = await testCase(s, "find me", { steps: ["one"] });
    const found = await send("GET", "/api/cases/by-key/lkp-1");
    expect(found.status).toBe(200);
    expect(found.body).toMatchObject({ id: c.id, case_key: "LKP-1", steps: ["one"] });
    expect((await send("GET", "/api/cases/by-key/LKP-99")).status).toBe(404);
    await send("DELETE", `/api/cases/${c.id}`);
    expect((await send("GET", "/api/cases/by-key/LKP-1")).status).toBe(404);
  });

  it("names the conflicting case by its ID when an automation link is taken", async () => {
    const p = await project("Links", "LNK");
    const s = await suite(p.id);
    const link = { automation_spec: "login.spec.ts", automation_title: "logs in" };
    await testCase(s, "linked", link);
    const dup = await send("POST", `/api/suites/${s}/cases`, { title: "again", ...link });
    expect(dup.status).toBe(409);
    expect(dup.body.error).toMatch(/^Case LNK-1 \("linked"\)/);
  });
});

describe("case IDs in runs", () => {
  it("copies the ID into the run and records results by ID", async () => {
    const p = await project("Runs", "RUN");
    const s = await suite(p.id);
    const login = await testCase(s, "Login");
    const search = await testCase(s, "Search");
    const run = (await send("POST", `/api/suites/${s}/runs`, { name: "R1" })).body as { id: number };
    // A case added after the run started is not part of it.
    const late = await testCase(s, "Late");

    const detail = (await send("GET", `/api/runs/${run.id}`)).body;
    expect(detail.cases.map((c: { case_key: string }) => c.case_key)).toEqual(["RUN-1", "RUN-2"]);

    const byKey = await send("POST", `/api/runs/${run.id}/results`, {
      case_key: "run-2",
      status: "failed",
      note: "no results page",
    });
    expect(byKey.status).toBe(201);
    expect(byKey.body).toMatchObject({ test_case_id: search.id, status: "failed" });

    const both = await send("POST", `/api/runs/${run.id}/results`, {
      case_key: "RUN-1",
      test_case_id: login.id,
      status: "passed",
    });
    expect(both.status).toBe(201);

    const mismatch = await send("POST", `/api/runs/${run.id}/results`, {
      case_key: "RUN-1",
      test_case_id: search.id,
      status: "passed",
    });
    expect(mismatch.status).toBe(400);
    expect(mismatch.body.error).toMatch(/name different cases/);

    const notInRun = await send("POST", `/api/runs/${run.id}/results`, {
      case_key: late.case_key,
      status: "passed",
    });
    expect(notInRun.status).toBe(400);
    expect(notInRun.body.error).toMatch(/RUN-3 is not part of this run/);

    const missing = await send("POST", `/api/runs/${run.id}/results`, { status: "passed" });
    expect(missing.status).toBe(400);
    expect(missing.body.error).toMatch(/case_key/);
  });
});
