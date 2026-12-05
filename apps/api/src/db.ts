import { DatabaseSync } from "node:sqlite";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
// dist/ sits one level below src/ after build; the migrations live next to it.
const MIGRATIONS = ["001_init.sql", "002_authoring.sql", "003_attachments.sql", "004_automation.sql"];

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
    db.exec(readFileSync(migrationPath(name), "utf-8"));
    db.prepare("INSERT INTO schema_migrations (name) VALUES (?)").run(name);
  }
  return db;
}

export function closeDb(): void {
  db?.close();
  db = null;
}
