import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import { corsOrigin, hostName, registerRequestGuards } from "../security.js";

// Same wiring as index.ts, with two stand-in routes so the guards can be
// tested without a database.
let app: FastifyInstance;

beforeAll(async () => {
  app = Fastify();
  registerRequestGuards(app);
  await app.register(cors, { origin: corsOrigin });
  app.get("/api/things", async () => [{ id: 1 }]);
  app.post("/api/things", async (_req, reply) => reply.code(201).send({ id: 2 }));
  app.delete("/api/things/1", async (_req, reply) => reply.code(204).send());
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

afterEach(() => {
  delete process.env.CASERRA_ALLOWED_ORIGINS;
  delete process.env.CASERRA_ALLOWED_HOSTS;
});

const LOCAL = { host: "127.0.0.1:3001" };

describe("CORS", () => {
  it("sends CORS headers to the Vite dev server origin", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/things",
      headers: { ...LOCAL, origin: "http://localhost:5173" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["access-control-allow-origin"]).toBe("http://localhost:5173");
  });

  it("sends no CORS headers to any other origin, so it cannot read responses", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/things",
      headers: { ...LOCAL, origin: "https://evil.example" },
    });
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("does not approve a preflight from another origin", async () => {
    const res = await app.inject({
      method: "OPTIONS",
      url: "/api/things",
      headers: {
        ...LOCAL,
        origin: "https://evil.example",
        "access-control-request-method": "DELETE",
      },
    });
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("uses CASERRA_ALLOWED_ORIGINS instead of the default when set", async () => {
    process.env.CASERRA_ALLOWED_ORIGINS = "https://qa.example.com/";
    const allowed = await app.inject({
      method: "GET",
      url: "/api/things",
      headers: { ...LOCAL, origin: "https://qa.example.com" },
    });
    expect(allowed.headers["access-control-allow-origin"]).toBe("https://qa.example.com");
    const oldDefault = await app.inject({
      method: "GET",
      url: "/api/things",
      headers: { ...LOCAL, origin: "http://localhost:5173" },
    });
    expect(oldDefault.headers["access-control-allow-origin"]).toBeUndefined();
  });
});

describe("cross-site writes", () => {
  it("rejects a POST from another origin, including a multipart form post", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/things",
      headers: {
        ...LOCAL,
        origin: "https://evil.example",
        "content-type": "multipart/form-data; boundary=x",
      },
      payload: "--x--\r\n",
    });
    expect(res.statusCode).toBe(403);
    expect(JSON.parse(res.body).error).toContain("https://evil.example");
  });

  it("rejects a DELETE from another origin", async () => {
    const res = await app.inject({
      method: "DELETE",
      url: "/api/things/1",
      headers: { ...LOCAL, origin: "https://evil.example" },
    });
    expect(res.statusCode).toBe(403);
  });

  it("accepts writes from the UI the API serves itself (same origin)", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/things",
      headers: { ...LOCAL, origin: "http://127.0.0.1:3001" },
      payload: {},
    });
    expect(res.statusCode).toBe(201);
  });

  it("accepts writes from an allowlisted origin", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/things",
      headers: { host: "localhost:5173", origin: "http://localhost:5173" },
      payload: {},
    });
    expect(res.statusCode).toBe(201);
  });

  it("accepts writes with no Origin header (curl, CI scripts)", async () => {
    const res = await app.inject({ method: "POST", url: "/api/things", headers: LOCAL, payload: {} });
    expect(res.statusCode).toBe(201);
  });
});

describe("Host header (DNS rebinding)", () => {
  it("accepts localhost, 127.0.0.1 and [::1] on any port", async () => {
    for (const host of ["localhost", "localhost:3001", "127.0.0.1:3001", "[::1]:3001"]) {
      const res = await app.inject({ method: "GET", url: "/api/things", headers: { host } });
      expect(res.statusCode, host).toBe(200);
    }
  });

  it("rejects any other host name, even for reads", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/things",
      headers: { host: "rebind.evil.example:3001" },
    });
    expect(res.statusCode).toBe(403);
    expect(JSON.parse(res.body).error).toContain("CASERRA_ALLOWED_HOSTS");
  });

  it("accepts a host added through CASERRA_ALLOWED_HOSTS", async () => {
    process.env.CASERRA_ALLOWED_HOSTS = "caserra.internal, localhost";
    const res = await app.inject({
      method: "GET",
      url: "/api/things",
      headers: { host: "caserra.internal:3001" },
    });
    expect(res.statusCode).toBe(200);
  });

  it("parses host names with ports and IPv6 brackets", () => {
    expect(hostName("127.0.0.1:3001")).toBe("127.0.0.1");
    expect(hostName("LOCALHOST")).toBe("localhost");
    expect(hostName("[::1]:3001")).toBe("::1");
  });
});
