import { createReadStream, existsSync, statSync } from "node:fs";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

/**
 * Serve the built web UI (apps/web/dist) from the API process, so a
 * production or Docker run is a single process on a single port: the UI
 * at /, the API under /api, same origin. In development the Vite dev
 * server serves the UI instead and this is a no-op when no build exists.
 *
 * Point CASERRA_WEB_DIST at another directory to override the location.
 */

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".woff2": "font/woff2",
  ".map": "application/json",
};

/** The web build directory, or null when there is no build to serve. */
export function resolveWebDist(): string | null {
  const here = dirname(fileURLToPath(import.meta.url));
  // Both src/ (tsx dev) and dist/ (built) sit at apps/api/<dir>, so the
  // web build is at apps/web/dist either way.
  const dir = process.env.CASERRA_WEB_DIST
    ? resolve(process.env.CASERRA_WEB_DIST)
    : resolve(here, "..", "..", "web", "dist");
  return existsSync(join(dir, "index.html")) ? dir : null;
}

function sendFile(reply: FastifyReply, path: string, cacheControl: string) {
  const type = CONTENT_TYPES[extname(path).toLowerCase()] ?? "application/octet-stream";
  reply
    .header("Content-Type", type)
    .header("Cache-Control", cacheControl)
    .header("X-Content-Type-Options", "nosniff")
    .header("Content-Length", statSync(path).size);
  return reply.send(createReadStream(path));
}

/**
 * Register the static UI handler. It only answers requests no API route
 * matched (Fastify's not-found handler), so /health and /api/* always
 * keep their JSON behaviour. Returns true when a web build is served.
 */
export function registerStaticWeb(
  app: FastifyInstance,
  distDir: string | null = resolveWebDist(),
): boolean {
  if (!distDir) return false;
  const root = resolve(distDir);
  const indexHtml = join(root, "index.html");

  app.setNotFoundHandler((req: FastifyRequest, reply: FastifyReply) => {
    const path = (req.url ?? "/").split("?")[0];
    const isApiPath = path === "/health" || path === "/api" || path.startsWith("/api/");
    if ((req.method !== "GET" && req.method !== "HEAD") || isApiPath) {
      return reply.code(404).send({ error: "Not found" });
    }

    let decoded: string;
    try {
      decoded = decodeURIComponent(path);
    } catch {
      return reply.code(400).send({ error: "Bad path" });
    }
    // Resolve inside the dist directory; anything escaping it (../,
    // encoded or not) is treated as not found, never served.
    const candidate = resolve(root, `.${decoded}`);
    const inside = candidate === root || candidate.startsWith(root + sep);
    if (inside && candidate !== root && existsSync(candidate) && statSync(candidate).isFile()) {
      const cache = decoded.startsWith("/assets/")
        ? "public, max-age=31536000, immutable" // Vite asset names are hashed
        : "no-cache";
      return sendFile(reply, candidate, cache);
    }
    // Unknown paths with a file extension are real 404s; extensionless
    // paths fall back to the SPA entry point.
    if (extname(decoded) !== "") {
      return reply.code(404).send({ error: "Not found" });
    }
    return sendFile(reply, indexHtml, "no-cache");
  });
  return true;
}
