import { existsSync } from "node:fs";
import { join } from "node:path";
import Fastify from "fastify";
import cors from "@fastify/cors";
import multipart from "@fastify/multipart";
import { openDb } from "./db.js";
import { registerRoutes } from "./routes.js";
import { registerStaticWeb } from "./static.js";
import { corsOrigin, registerRequestGuards } from "./security.js";
import { MAX_ATTACHMENT_BYTES } from "./uploads.js";
import { markStaleAutomationRunsFailed } from "./runner.js";

const app = Fastify({ logger: true });

// Connect and apply the schema first; the routes need an open database.
const db = await openDb().catch((err: Error) => {
  console.error(err.message);
  process.exit(1);
});

// Versions before PostgreSQL kept everything in this file. It is not
// imported and not touched; say so instead of showing an empty Caserra.
const oldDatabase = process.env.CASERRA_DB || join(process.cwd(), "data", "caserra.db");
if (existsSync(oldDatabase)) {
  app.log.warn(
    `Found a SQLite database from an older Caserra at ${oldDatabase}. ` +
      "Caserra now stores its data in PostgreSQL and does not import this file; it was left as it is.",
  );
}

// No auth yet: only allowlisted origins get CORS, and Host / Origin are
// checked on every request (see security.ts).
registerRequestGuards(app);
await app.register(cors, { origin: corsOrigin });
await app.register(multipart, { limits: { fileSize: MAX_ATTACHMENT_BYTES } });
registerRoutes(app);
// Serve the built web UI from this process when a build exists, so a
// production or Docker run is one process on one port. In development
// the Vite dev server serves the UI and this is a no-op.
const servingWeb = registerStaticWeb(app);

const port = Number(process.env.PORT ?? 3001);
const host = process.env.HOST ?? "127.0.0.1";

try {
  await markStaleAutomationRunsFailed(db); // a run left in_progress by a restart
  await app.listen({ port, host });
  console.log(
    `Caserra API listening on http://${host}:${port}` +
      (servingWeb ? " (web UI served at /)" : ""),
  );
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
