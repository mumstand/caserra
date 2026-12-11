import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";

// The API serves the built web UI from the same process (single-port
// production / Docker runs). These tests use a throwaway dist directory
// so they do not depend on a real web build existing.
let app: FastifyInstance;
let dir: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "caserra-static-test-"));
  const dist = join(dir, "dist");
  mkdirSync(join(dist, "assets"), { recursive: true });
  writeFileSync(join(dist, "index.html"), "<h1>Caserra</h1>");
  writeFileSync(join(dist, "assets", "app-abc123.js"), "console.log('caserra');");
  writeFileSync(join(dir, "secret.txt"), "do not serve me");

  const Fastify = (await import("fastify")).default;
  const { registerStaticWeb } = await import("../static.js");
  app = Fastify();
  app.get("/health", async () => ({ ok: true }));
  app.get("/api/projects", async () => []);
  expect(registerStaticWeb(app, dist)).toBe(true);
  await app.ready();
});

afterAll(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("static web UI serving", () => {
  it("serves index.html at /", async () => {
    const res = await app.inject({ method: "GET", url: "/" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/html");
    expect(res.body).toContain("Caserra");
  });

  it("serves hashed assets with an immutable cache header", async () => {
    const res = await app.inject({ method: "GET", url: "/assets/app-abc123.js" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/javascript");
    expect(res.headers["cache-control"]).toContain("immutable");
    expect(res.body).toContain("caserra");
  });

  it("falls back to index.html for extensionless SPA paths", async () => {
    const res = await app.inject({ method: "GET", url: "/projects/1/suites/2" });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("Caserra");
  });

  it("404s missing files and unknown API paths as JSON", async () => {
    const missing = await app.inject({ method: "GET", url: "/assets/nope.js" });
    expect(missing.statusCode).toBe(404);
    expect(JSON.parse(missing.body)).toEqual({ error: "Not found" });

    const api = await app.inject({ method: "GET", url: "/api/unknown" });
    expect(api.statusCode).toBe(404);
    expect(JSON.parse(api.body)).toEqual({ error: "Not found" });
  });

  it("does not shadow API routes", async () => {
    const health = await app.inject({ method: "GET", url: "/health" });
    expect(JSON.parse(health.body)).toEqual({ ok: true });
    const projects = await app.inject({ method: "GET", url: "/api/projects" });
    expect(JSON.parse(projects.body)).toEqual([]);
  });

  it("never serves files outside the dist directory", async () => {
    for (const url of ["/../secret.txt", "/%2e%2e/secret.txt", "/assets/../../secret.txt"]) {
      const res = await app.inject({ method: "GET", url });
      expect(res.body).not.toContain("do not serve me");
    }
  });

  it("is a no-op when there is no web build", async () => {
    const Fastify = (await import("fastify")).default;
    const { registerStaticWeb } = await import("../static.js");
    const bare = Fastify();
    expect(registerStaticWeb(bare, null)).toBe(false);
    await bare.close();
  });
});
