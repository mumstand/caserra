import { DatabaseSync } from "node:sqlite";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
// dist/ sits one level below src/ after build; the schema lives next to it.
const schemaPath = join(here, "..", "migrations", "001_init.sql");
const srcSchemaPath = join(here, "migrations", "001_init.sql");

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
  let schema: string;
  try {
    schema = readFileSync(schemaPath, "utf-8");
  } catch {
    schema = readFileSync(srcSchemaPath, "utf-8");
  }
  db.exec(schema);
  return db;
}

export function closeDb(): void {
  db?.close();
  db = null;
}
