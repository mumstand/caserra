import pg from "pg";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";

/**
 * PostgreSQL access: one connection pool, a migration runner, and a thin
 * query interface (`all` / `get` / `run` / `tx`) over plain SQL with $1,
 * $2, ... placeholders.
 */

const MIGRATIONS = ["001_init.sql", "002_case_tags.sql"];

/** The database `docker compose up -d db` starts (see compose.yaml). */
const DEFAULT_DATABASE_URL = "postgres://caserra:caserra@127.0.0.1:55432/caserra";

/** How long startup waits for PostgreSQL to accept connections. */
const DEFAULT_WAIT_MS = 30_000;

const CONNECT_TIMEOUT_MS = 3_000;

// Arbitrary fixed keys for pg_advisory_xact_lock.
const MIGRATION_LOCK = 727_001;
const AUTHORING_LOCK = 727_002;

/** Queries that run on the pool or inside a transaction. */
export interface Queries {
  /** Every row. */
  all<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  /** The first row, or undefined when there is none. */
  get<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | undefined>;
  /** Execute a write and return how many rows it touched. */
  run(sql: string, params?: unknown[]): Promise<number>;
}

export interface Db extends Queries {
  /**
   * Run `fn` in one transaction: committed when it resolves, rolled back
   * when it throws. Inside `fn` use only the `tx` argument; a query on
   * the outer `Db` would run on another connection. Send HTTP replies
   * after `tx()` resolves, never inside, so a client is not told about a
   * change that is not committed yet.
   */
  tx<T>(fn: (tx: Queries) => Promise<T>): Promise<T>;
}

export function databaseUrl(): string {
  return process.env.CASERRA_DATABASE_URL || DEFAULT_DATABASE_URL;
}

/** "host:port/database" for messages; never includes the password. */
function databaseLabel(): string {
  try {
    const u = new URL(databaseUrl());
    return `${u.hostname}:${u.port || 5432}${u.pathname}`;
  } catch {
    return "the address in CASERRA_DATABASE_URL";
  }
}

const TIMESTAMPTZ = 1184;
const BIGINT = 20;

const typeParsers = {
  getTypeParser(oid: number, format?: "text" | "binary") {
    // The API returns times as "YYYY-MM-DD HH:MM:SS" in UTC. Sessions run
    // in UTC (see createPool), so cutting off fraction and offset is enough.
    if (oid === TIMESTAMPTZ) return (value: string) => value.slice(0, 19);
    // COUNT(*) is a bigint, which pg returns as a string by default.
    if (oid === BIGINT) return Number;
    return pg.types.getTypeParser(oid, format as "text");
  },
};

function createPool(): pg.Pool {
  const pool = new pg.Pool({
    connectionString: databaseUrl(),
    options: "-c timezone=UTC",
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    types: typeParsers as pg.CustomTypesConfig,
  });
  // An idle connection that drops (database restart) emits an error here;
  // without a listener it would crash the process. The pool reconnects.
  pool.on("error", (err) => {
    console.error(`Lost a database connection: ${err.message}`);
  });
  return pool;
}

/** PostgreSQL text cannot hold NUL characters; drop them instead of failing. */
function clean(params: unknown[]): unknown[] {
  return params.map((p) => (typeof p === "string" ? p.replaceAll("\0", "") : p));
}

function queries(client: pg.Pool | pg.PoolClient): Queries {
  return {
    async all<T>(sql: string, params: unknown[] = []) {
      return (await client.query(sql, clean(params))).rows as T[];
    },
    async get<T>(sql: string, params: unknown[] = []) {
      return (await client.query(sql, clean(params))).rows[0] as T | undefined;
    },
    async run(sql: string, params: unknown[] = []) {
      return (await client.query(sql, clean(params))).rowCount ?? 0;
    },
  };
}

async function transaction<T>(
  pool: pg.Pool,
  fn: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  let broken: Error | undefined;
  // A checked-out client reports a dropped connection as an event too.
  const onError = (err: Error) => {
    broken = err;
  };
  client.on("error", onError);
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackErr) {
      broken = rollbackErr as Error;
    }
    throw err;
  } finally {
    client.off("error", onError);
    client.release(broken); // a broken connection is discarded, not reused
  }
}

/**
 * Serialise changes to projects and test cases until the transaction
 * ends. Case numbers, the order in a suite and unique automation links
 * are read first and written after, so two such changes must not overlap.
 * They take milliseconds; reads and result recording do not wait.
 */
export async function lockAuthoring(tx: Queries): Promise<void> {
  await tx.get("SELECT pg_advisory_xact_lock($1)", [AUTHORING_LOCK]);
}

/** The violated constraint or unique index, when `err` is a unique violation. */
export function uniqueViolation(err: unknown): string | null {
  return err instanceof pg.DatabaseError && err.code === "23505" ? (err.constraint ?? "") : null;
}

/**
 * An ID from a URL or request body as a value PostgreSQL accepts for an
 * integer column. Anything that cannot be an ID becomes 0, which no row
 * has, so the lookup answers "not found" instead of a database error.
 */
export function dbId(value: unknown): number {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 && n <= 2_147_483_647 ? n : 0;
}

// Wrong password, unknown role or unknown database: waiting will not help.
function isConfigurationError(err: unknown): boolean {
  const code = (err as { code?: string }).code ?? "";
  return code.startsWith("28") || code === "3D000";
}

function reason(err: unknown): string {
  // Node wraps "refused on ::1 and on 127.0.0.1" in an error with no message.
  if (err instanceof AggregateError) return err.errors.map((e) => (e as Error).message).join("; ");
  return (err as Error).message;
}

async function waitUntilReady(pool: pg.Pool, waitMs: number): Promise<void> {
  const deadline = Date.now() + waitMs;
  let announced = false;
  for (;;) {
    try {
      await pool.query("SELECT 1");
      return;
    } catch (err) {
      if (isConfigurationError(err)) {
        throw new Error(
          `PostgreSQL at ${databaseLabel()} refused the login: ${reason(err)}. ` +
            "Check CASERRA_DATABASE_URL.",
        );
      }
      if (Date.now() >= deadline) {
        throw new Error(
          `Could not reach PostgreSQL at ${databaseLabel()} within ${Math.round(waitMs / 1000)}s: ` +
            `${reason(err)}. Start it with "docker compose up -d db", or set ` +
            "CASERRA_DATABASE_URL to your own server.",
        );
      }
      if (!announced) {
        console.log(`Waiting for PostgreSQL at ${databaseLabel()} ...`);
        announced = true;
      }
      await sleep(Math.min(500, Math.max(0, deadline - Date.now())));
    }
  }
}

// Both src/ (tsx, tests) and dist/ (after build) sit next to migrations/.
const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), "..", "migrations");

/**
 * Apply the migrations this database does not have yet, all in one
 * transaction: a failure leaves the database as it was. The lock makes
 * two processes that start together (seed and API) take turns.
 */
async function migrate(pool: pg.Pool): Promise<void> {
  await transaction(pool, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock($1)", [MIGRATION_LOCK]);
    await client.query(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
         name TEXT PRIMARY KEY,
         applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
       )`,
    );
    const { rows } = await client.query<{ name: string }>("SELECT name FROM schema_migrations");
    const applied = new Set(rows.map((r) => r.name));
    for (const name of MIGRATIONS) {
      if (applied.has(name)) continue;
      await client.query(readFileSync(join(migrationsDir, name), "utf-8"));
      await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [name]);
    }
  });
}

let pool: pg.Pool | null = null;
let db: Db | null = null;

/** Connect (waiting for the server if needed) and bring the schema up to date. */
export async function openDb({ waitMs = DEFAULT_WAIT_MS } = {}): Promise<Db> {
  if (db) return db;
  const opening = createPool();
  try {
    await waitUntilReady(opening, waitMs);
    await migrate(opening);
  } catch (err) {
    await opening.end();
    throw err;
  }
  pool = opening;
  db = {
    ...queries(opening),
    tx: (fn) => transaction(opening, (client) => fn(queries(client))),
  };
  return db;
}

/** The open database; call openDb() first. */
export function getDb(): Db {
  if (!db) throw new Error("The database is not open yet; call openDb() first");
  return db;
}

/** True when the database answers a query within a few seconds. */
export async function isDbReady(): Promise<boolean> {
  if (!pool) return false;
  const timeout = new AbortController();
  try {
    return await Promise.race([
      pool.query("SELECT 1").then(
        () => true,
        () => false,
      ),
      sleep(CONNECT_TIMEOUT_MS, false, { signal: timeout.signal }),
    ]);
  } finally {
    timeout.abort();
  }
}

export async function closeDb(): Promise<void> {
  const closing = pool;
  pool = null;
  db = null;
  await closing?.end();
}
