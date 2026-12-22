import { DatabaseSync } from "node:sqlite";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { backfillCaseKeys } from "./caseKeys.js";

const here = dirname(fileURLToPath(import.meta.url));
// dist/ sits one level below src/ after build; the migrations live next to it.
const MIGRATIONS = [
  "001_init.sql",
  "002_authoring.sql",
  "003_attachments.sql",
  "004_automation.sql",
  "005_run_snapshots.sql",
  "006_job_integrity.sql",
  "007_case_ids.sql",
];

/**
 * Data steps that SQL alone cannot do, run right after the migration of
 * the same name and inside its transaction.
 */
const MIGRATION_STEPS: Record<string, (conn: DatabaseSync) => void> = {
  "007_case_ids.sql": backfillCaseKeys,
};

function migrationPath(name: string): string {
  const built = join(here, "..", "migrations", name);
  const src = join(here, "migrations", name);
  try {
    readFileSync(built, "utf-8");
    return built;
  } catch {
    return src;
  }
}

export function dbPath(): string {
  return process.env.CASERRA_DB || join(process.cwd(), "data", "caserra.db");
}

let db: DatabaseSync | null = null;

/**
 * Apply one migration and record it atomically. Foreign key enforcement
 * is off while it runs (SQLite ignores that pragma inside a transaction,
 * so it is set first), which lets a migration rebuild a table without
 * cascading deletes; the result is checked before committing.
 */
function applyMigration(conn: DatabaseSync, name: string): void {
  conn.exec("PRAGMA foreign_keys = OFF");
  try {
    conn.exec("BEGIN");
    try {
      conn.exec(readFileSync(migrationPath(name), "utf-8"));
      MIGRATION_STEPS[name]?.(conn);
      const broken = conn.prepare("PRAGMA foreign_key_check").all();
      if (broken.length > 0) {
        throw new Error(
          `Migration ${name} left ${broken.length} broken foreign key reference(s); ` +
            "nothing was changed.",
        );
      }
      conn.prepare("INSERT INTO schema_migrations (name) VALUES (?)").run(name);
      conn.exec("COMMIT");
    } catch (err) {
      conn.exec("ROLLBACK");
      throw err;
    }
  } finally {
    conn.exec("PRAGMA foreign_keys = ON");
  }
}

export function getDb(): DatabaseSync {
  if (db) return db;
  const path = dbPath();
  mkdirSync(dirname(path), { recursive: true });
  db = new DatabaseSync(path);
  db.exec("PRAGMA foreign_keys = ON");
  db.exec(
    `CREATE TABLE IF NOT EXISTS schema_migrations (
       name TEXT PRIMARY KEY,
       applied_at TEXT NOT NULL DEFAULT (datetime('now'))
     )`,
  );
  // Databases created by M1 applied 001 without tracking; mark it applied.
  const hasCases = (
    db
      .prepare(
        "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'test_cases'",
      )
      .get() as { n: number }
  ).n;
  if (hasCases > 0) {
    db.prepare("INSERT OR IGNORE INTO schema_migrations (name) VALUES ('001_init.sql')").run();
  }
  for (const name of MIGRATIONS) {
    const applied = db.prepare("SELECT 1 FROM schema_migrations WHERE name = ?").get(name);
    if (applied) continue;
    applyMigration(db, name);
  }
  return db;
}

export function closeDb(): void {
  db?.close();
  db = null;
}
