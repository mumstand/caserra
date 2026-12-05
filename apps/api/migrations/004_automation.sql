-- Caserra schema, migration 004 (M4: automation execution).
-- Links test cases to the Playwright spec + test title that implements
-- them, and tracks local automation runs. Applied once via the
-- schema_migrations table in db.ts.

ALTER TABLE test_cases ADD COLUMN automation_spec TEXT NOT NULL DEFAULT '';
ALTER TABLE test_cases ADD COLUMN automation_title TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS automation_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  suite_id INTEGER NOT NULL REFERENCES suites(id) ON DELETE CASCADE,
  run_id INTEGER REFERENCES runs(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'in_progress'
    CHECK (status IN ('in_progress', 'completed', 'failed')),
  error TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  finished_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_automation_runs_suite
  ON automation_runs (suite_id);
