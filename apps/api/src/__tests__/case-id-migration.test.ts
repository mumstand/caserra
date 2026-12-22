import { afterAll, describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Migration 007 on a database that already has projects, cases (one
// archived), and a run: every project gets a key derived from its name,
// every case an ID in creation order, and the run snapshot the same IDs.

const migrations = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "migrations");
const BEFORE_007 = [
  "001_init.sql",
  "002_authoring.sql",
  "003_attachments.sql",
  "004_automation.sql",
  "005_run_snapshots.sql",
  "006_job_integrity.sql",
];

const dir = mkdtempSync(join(tmpdir(), "caserra-case-id-migration-"));

afterAll(async () => {
  const { closeDb } = await import("../db.js");
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

function legacyDatabase(path: string): void {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA foreign_keys = OFF");
  db.exec(
    "CREATE TABLE schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))",
  );
  for (const name of BEFORE_007) {
    db.exec(readFileSync(join(migrations, name), "utf-8"));
    db.prepare("INSERT INTO schema_migrations (name) VALUES (?)").run(name);
  }
  db.exec("PRAGMA foreign_keys = ON");
  db.exec(`
    INSERT INTO projects (id, name) VALUES (1, 'Mobile Checkout'), (2, 'Mobile Checkout'), (3, 'Café');
    INSERT INTO suites (id, project_id, name) VALUES (10, 1, 'Smoke'), (11, 1, 'Regression'),
      (20, 2, 'Smoke'), (30, 3, 'Only');
    INSERT INTO test_cases (id, suite_id, title, sort_order) VALUES
      (100, 10, 'first', 1), (101, 11, 'second', 1), (102, 10, 'third', 2),
      (200, 20, 'other project', 1);
    UPDATE test_cases SET archived_at = datetime('now') WHERE id = 102;
    INSERT INTO runs (id, suite_id, name) VALUES (1000, 10, 'Old run');
    INSERT INTO run_cases (run_id, test_case_id, title) VALUES (1000, 100, 'first'), (1000, 102, 'third');
    INSERT INTO results (run_id, test_case_id, status) VALUES (1000, 100, 'passed');
  `);
  db.close();
}

describe("migration 007 on existing data", () => {
  it("gives projects keys and every case a stable ID", async () => {
    const path = join(dir, "legacy.db");
    legacyDatabase(path);
    process.env.CASERRA_DB = path;
    const { getDb } = await import("../db.js");
    const db = getDb();

    const projects = db.prepare("SELECT id, key, next_case_number FROM projects ORDER BY id").all();
    expect(projects).toEqual([
      { id: 1, key: "MC", next_case_number: 4 },
      { id: 2, key: "MC2", next_case_number: 2 },
      { id: 3, key: "CAF", next_case_number: 1 },
    ]);

    const cases = db.prepare("SELECT id, case_key FROM test_cases ORDER BY id").all();
    expect(cases).toEqual([
      { id: 100, case_key: "MC-1" },
      { id: 101, case_key: "MC-2" },
      { id: 102, case_key: "MC-3" }, // archived cases keep a number too
      { id: 200, case_key: "MC2-1" },
    ]);

    const snapshot = db
      .prepare("SELECT test_case_id, case_key FROM run_cases WHERE run_id = 1000 ORDER BY test_case_id")
      .all();
    expect(snapshot).toEqual([
      { test_case_id: 100, case_key: "MC-1" },
      { test_case_id: 102, case_key: "MC-3" },
    ]);

    const { allocateCaseKey } = await import("../caseKeys.js");
    expect(allocateCaseKey(db, 10)).toBe("MC-4");
    expect(
      db.prepare("SELECT 1 FROM schema_migrations WHERE name = '007_case_ids.sql'").get(),
    ).toBeTruthy();
  });
});
