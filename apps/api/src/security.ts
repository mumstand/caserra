import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

/**
 * Browser-facing protection for an API that has no authentication yet.
 *
 * Caserra listens on loopback by default, but any website open in the
 * tester's browser can still send requests to http://127.0.0.1:3001.
 * Three checks close that gap:
 *
 * 1. CORS only answers allowlisted origins (CASERRA_ALLOWED_ORIGINS,
 *    default: the Vite dev server). The UI served by the API itself is
 *    same-origin and needs no CORS at all.
 * 2. State-changing requests (POST, PUT, PATCH, DELETE) that carry an
 *    Origin header must come from the API's own origin or an allowlisted
 *    one. This also stops "simple" cross-site requests such as a
 *    multipart form post, which a browser sends without a preflight.
 *    Requests without an Origin header (curl, CI scripts) are not
 *    browser cross-site requests and pass.
 * 3. The Host header must name an allowed host (CASERRA_ALLOWED_HOSTS,
 *    default: localhost, 127.0.0.1, ::1), which defeats DNS rebinding:
 *    a hostile domain re-pointed at 127.0.0.1 still sends its own name.
 */

export const DEFAULT_ALLOWED_ORIGINS = ["http://localhost:5173", "http://127.0.0.1:5173"];
export const DEFAULT_ALLOWED_HOSTS = ["localhost", "127.0.0.1", "::1"];

const UNSAFE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function listFromEnv(value: string | undefined, fallback: string[]): string[] {
  if (value === undefined || value.trim() === "") return fallback;
  return value
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function allowedOrigins(): string[] {
  return listFromEnv(process.env.CASERRA_ALLOWED_ORIGINS, DEFAULT_ALLOWED_ORIGINS).map((o) =>
    o.replace(/\/+$/, "").toLowerCase(),
  );
}

export function allowedHosts(): string[] {
  return listFromEnv(process.env.CASERRA_ALLOWED_HOSTS, DEFAULT_ALLOWED_HOSTS).map((h) =>
    h.toLowerCase(),
  );
}

/** The host name of a Host header, without the port: "127.0.0.1:3001" →
 *  "127.0.0.1", "[::1]:3001" → "::1". */
export function hostName(hostHeader: string): string {
  const h = hostHeader.trim().toLowerCase();
  if (h.startsWith("[")) {
    const end = h.indexOf("]");
    return end === -1 ? h : h.slice(1, end);
  }
  const colon = h.lastIndexOf(":");
  return colon === -1 ? h : h.slice(0, colon);
}

/** True when the Origin header names the same scheme-less host:port the
 *  request was sent to, i.e. the UI served by this API process. */
function isSameOrigin(origin: string, hostHeader: string | undefined): boolean {
  if (!hostHeader) return false;
  try {
    return new URL(origin).host.toLowerCase() === hostHeader.trim().toLowerCase();
  } catch {
    return false;
  }
}

export function isAllowedOrigin(origin: string): boolean {
  return allowedOrigins().includes(origin.replace(/\/+$/, "").toLowerCase());
}

/** CORS origin callback for @fastify/cors: reflect allowlisted origins
 *  only; everything else gets no CORS headers. */
export function corsOrigin(
  origin: string | undefined,
  cb: (err: Error | null, allow: boolean) => void,
): void {
  cb(null, origin !== undefined && isAllowedOrigin(origin));
}

function forbidden(reply: FastifyReply, message: string) {
  return reply.code(403).send({ error: message });
}

export function registerRequestGuards(app: FastifyInstance): void {
  app.addHook("onRequest", async (req: FastifyRequest, reply: FastifyReply) => {
    const host = req.headers.host;
    if (!host || !allowedHosts().includes(hostName(host))) {
      return forbidden(
        reply,
        `Host '${host ?? ""}' is not allowed. Open Caserra via localhost or 127.0.0.1, ` +
          "or add this host name to CASERRA_ALLOWED_HOSTS.",
      );
    }
    const origin = req.headers.origin;
    if (
      UNSAFE_METHODS.has(req.method) &&
      typeof origin === "string" &&
      origin !== "" &&
      !isSameOrigin(origin, host) &&
      !isAllowedOrigin(origin)
    ) {
      return forbidden(
        reply,
        `Requests from origin '${origin}' are not allowed. ` +
          "Add it to CASERRA_ALLOWED_ORIGINS if you trust it.",
      );
    }
  });
}
