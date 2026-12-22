import { randomBytes } from "node:crypto";
import pg from "pg";
import { closeDb, databaseUrl, openDb, type Db } from "../db.js";

// Tests run against a real PostgreSQL. Every test file gets its own empty
// database on the server CASERRA_DATABASE_URL points at (by default the
// one `docker compose up -d db` starts) and drops it afterwards. The
// database named in the URL itself is never written to.
const serverUrl = databaseUrl();
let name = "";

async function onServer(sql: string): Promise<void> {
  const client = new pg.Client({ connectionString: serverUrl });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

/** Create an empty database and point CASERRA_DATABASE_URL at it. */
export async function createTestDb(): Promise<void> {
  name = `caserra_test_${randomBytes(6).toString("hex")}`;
  try {
    await onServer(`CREATE DATABASE ${name}`);
  } catch (err) {
    throw new Error(
      "The API tests need a PostgreSQL server and a user that may create databases. Start one " +
        'with "docker compose up -d db", or set CASERRA_DATABASE_URL to your own.',
      { cause: err },
    );
  }
  const url = new URL(serverUrl);
  url.pathname = `/${name}`;
  process.env.CASERRA_DATABASE_URL = url.toString();
}

export async function openTestDb(): Promise<Db> {
  await createTestDb();
  return openDb({ waitMs: 0 });
}

export async function dropTestDb(): Promise<void> {
  await closeDb();
  process.env.CASERRA_DATABASE_URL = serverUrl;
  if (name) await onServer(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
}
