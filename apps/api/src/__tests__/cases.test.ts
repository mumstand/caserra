import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";

// The API reads CASERRA_DB when getDb() first runs, so point it at a
// throwaway file before importing the routes module.
let app: FastifyInstance;
let dir: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "caserra-m2-test-"));
  process.env.CASERRA_DB = join(dir, "test.db");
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

async function createCase(
  suiteId: number,
  input: Record<string, unknown>,
): Promise<{ id: number; suite_id: number; title: string; requirement_link: string; sort_order: number }> {
  const res = await app.inject({
    method: "POST",
    url: `/api/suites/${suiteId}/cases`,
    payload: input,
  });
  expect(res.statusCode).toBe(201);
  return JSON.parse(res.body) as {
    id: number;
    suite_id: number;
    title: string;
    requirement_link: string;
    sort_order: number;
  };
}

async function listCases(suiteId: number) {
  const res = await app.inject({ method: "GET", url: `/api/suites/${suiteId}/cases` });
  expect(res.statusCode).toBe(200);
  return JSON.parse(res.body) as { id: number; title: string; requirement_link: string }[];
}

describe("test case authoring", () => {
  it("creates a case with a requirement link and returns it on GET", async () => {
    const project = await createProject("Authoring project");
    const suite = await createSuite(project.id, "Authoring suite");
    const created = await createCase(suite.id, {
      title: "Check the dashboard",
      description: "Smoke check",
      priority: "high",
      preconditions: "Logged in",
      steps: ["Open the dashboard"],
      expected_result: "Widgets load",
      requirement_link: "REQ-42",
    });
    expect(created.requirement_link).toBe("REQ-42");
    expect(created.sort_order).toBe(1);

    const res = await app.inject({ method: "GET", url: `/api/cases/${created.id}` });
    expect(res.statusCode).toBe(200);
    const fetched = JSON.parse(res.body) as { title: string; requirement_link: string };
    expect(fetched.title).toBe("Check the dashboard");
    expect(fetched.requirement_link).toBe("REQ-42");
  });

  it("PATCH changes title and requirement link and leaves other fields alone", async () => {
    const project = await createProject("Patch project");
    const suite = await createSuite(project.id, "Patch suite");
    const created = await createCase(suite.id, {
      title: "Old title",
      description: "Keep me",
      priority: "low",
      steps: [],
      expected_result: "Done",
      requirement_link: "REQ-1",
    });
    const res = await app.inject({
      method: "PATCH",
      url: `/api/cases/${created.id}`,
      payload: { title: "New title", requirement_link: "REQ-2" },
    });
    expect(res.statusCode).toBe(200);
    const updated = JSON.parse(res.body) as {
      title: string;
      description: string;
      requirement_link: string;
      priority: string;
    };
    expect(updated.title).toBe("New title");
    expect(updated.requirement_link).toBe("REQ-2");
    expect(updated.description).toBe("Keep me");
    expect(updated.priority).toBe("low");
  });

  it("moves a case to another suite, at the end of that suite", async () => {
    const project = await createProject("Move project");
    const from = await createSuite(project.id, "Source suite");
    const to = await createSuite(project.id, "Target suite");
    const staying = await createCase(to.id, { title: "Already there", steps: [] });
    const moving = await createCase(from.id, { title: "Moving case", steps: [] });

    const res = await app.inject({
      method: "POST",
      url: `/api/cases/${moving.id}/move`,
      payload: { suite_id: to.id },
    });
    expect(res.statusCode).toBe(200);
    const moved = JSON.parse(res.body) as { suite_id: number; sort_order: number };
    expect(moved.suite_id).toBe(to.id);
    expect(moved.sort_order).toBeGreaterThan(staying.sort_order);

    const fromCases = await listCases(from.id);
    expect(fromCases.map((c) => c.id)).not.toContain(moving.id);
    const toCases = await listCases(to.id);
    expect(toCases.map((c) => c.id)).toEqual([staying.id, moving.id]);
  });

  it("returns 404 when moving to a missing suite", async () => {
    const project = await createProject("Move 404 project");
    const suite = await createSuite(project.id, "Only suite");
    const c = await createCase(suite.id, { title: "Lonely case", steps: [] });
    const res = await app.inject({
      method: "POST",
      url: `/api/cases/${c.id}/move`,
      payload: { suite_id: 99999 },
    });
    expect(res.statusCode).toBe(404);
  });

  it("reorders cases with up/down and treats the edges as no-ops", async () => {
    const project = await createProject("Reorder project");
    const suite = await createSuite(project.id, "Reorder suite");
    const first = await createCase(suite.id, { title: "First", steps: [] });
    const second = await createCase(suite.id, { title: "Second", steps: [] });
    const third = await createCase(suite.id, { title: "Third", steps: [] });

    const up = await app.inject({
      method: "POST",
      url: `/api/cases/${second.id}/reorder`,
      payload: { direction: "up" },
    });
    expect(up.statusCode).toBe(200);
    let titles = (await listCases(suite.id)).map((c) => c.title);
    expect(titles).toEqual(["Second", "First", "Third"]);

    const down = await app.inject({
      method: "POST",
      url: `/api/cases/${second.id}/reorder`,
      payload: { direction: "down" },
    });
    expect(down.statusCode).toBe(200);
    titles = (await listCases(suite.id)).map((c) => c.title);
    expect(titles).toEqual(["First", "Second", "Third"]);

    const edgeUp = await app.inject({
      method: "POST",
      url: `/api/cases/${first.id}/reorder`,
      payload: { direction: "up" },
    });
    expect(edgeUp.statusCode).toBe(200);
    titles = (await listCases(suite.id)).map((c) => c.title);
    expect(titles).toEqual(["First", "Second", "Third"]);

    const edgeDown = await app.inject({
      method: "POST",
      url: `/api/cases/${third.id}/reorder`,
      payload: { direction: "down" },
    });
    expect(edgeDown.statusCode).toBe(200);
    titles = (await listCases(suite.id)).map((c) => c.title);
    expect(titles).toEqual(["First", "Second", "Third"]);
  });

  it("deletes a case and GET then 404s", async () => {
    const project = await createProject("Delete project");
    const suite = await createSuite(project.id, "Delete suite");
    const c = await createCase(suite.id, { title: "Doomed case", steps: [] });
    const del = await app.inject({ method: "DELETE", url: `/api/cases/${c.id}` });
    expect(del.statusCode).toBe(204);
    const get = await app.inject({ method: "GET", url: `/api/cases/${c.id}` });
    expect(get.statusCode).toBe(404);
    const remaining = await listCases(suite.id);
    expect(remaining.map((x) => x.id)).not.toContain(c.id);
  });
});
