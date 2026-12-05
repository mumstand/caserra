import Fastify from "fastify";
import cors from "@fastify/cors";
import multipart from "@fastify/multipart";
import { getDb } from "./db.js";
import { registerRoutes } from "./routes.js";
import { MAX_ATTACHMENT_BYTES } from "./uploads.js";

const app = Fastify({ logger: true });

await app.register(cors, { origin: true });
await app.register(multipart, { limits: { fileSize: MAX_ATTACHMENT_BYTES } });
registerRoutes(app);

const port = Number(process.env.PORT ?? 3001);
const host = process.env.HOST ?? "127.0.0.1";

try {
  getDb(); // create the SQLite file and apply the schema
  await app.listen({ port, host });
  console.log(`Caserra API listening on http://${host}:${port}`);
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
