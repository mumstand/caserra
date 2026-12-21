-- Caserra schema, migration 005: run history that does not change.
--
-- 1. Test cases are archived (soft deleted) instead of deleted, and carry
--    a version number that goes up on every edit.
-- 2. run_cases holds a copy of each case as it was when the run was
--    created. Run pages and summaries read from this copy, so editing,
--    moving or archiving a case later does not rewrite past runs.
-- 3. results.test_case_id no longer cascades: deleting a case row can no
--    longer silently remove results and evidence from past runs.
--
-- Applied once via schema_migrations in db.ts, inside a transaction with
-- foreign key enforcement switched off (needed for step 3's table
-- rebuild; db.ts runs PRAGMA foreign_key_check before committing).

ALTER TABLE test_cases ADD COLUMN archived_at TEXT;
ALTER TABLE test_cases ADD COLUMN version INTEGER NOT NULL DEFAULT 1;

CREATE TABLE IF NOT EXISTS run_cases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  test_case_id INTEGER NOT NULL REFERENCES test_cases(id),
  case_version INTEGER NOT NULL DEFAULT 1,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  priority TEXT NOT NULL DEFAULT 'medium',
  preconditions TEXT NOT NULL DEFAULT '',
  steps TEXT NOT NULL DEFAULT '[]',
  expected_result TEXT NOT NULL DEFAULT '',
  requirement_link TEXT NOT NULL DEFAULT '',
  automation_spec TEXT NOT NULL DEFAULT '',
  automation_title TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  UNIQUE (run_id, test_case_id)
);

CREATE INDEX IF NOT EXISTS idx_run_cases_run ON run_cases (run_id, sort_order);

-- Backfill runs created before this migration. The original wording of a
-- case at run time was never stored, so the best available copy is the
-- case as it is now. Each run gets the cases currently in its suite plus
-- any case that already has a result in it (a case moved to another
-- suite after the run keeps its place in the old run).
INSERT OR IGNORE INTO run_cases
  (run_id, test_case_id, case_version, title, description, priority, preconditions,
   steps, expected_result, requirement_link, automation_spec, automation_title, sort_order)
SELECT r.id, c.id, c.version, c.title, c.description, c.priority, c.preconditions,
       c.steps, c.expected_result, c.requirement_link, c.automation_spec,
       c.automation_title, c.sort_order
  FROM runs r
  JOIN test_cases c ON c.suite_id = r.suite_id;

INSERT OR IGNORE INTO run_cases
  (run_id, test_case_id, case_version, title, description, priority, preconditions,
   steps, expected_result, requirement_link, automation_spec, automation_title, sort_order)
SELECT res.run_id, c.id, c.version, c.title, c.description, c.priority, c.preconditions,
       c.steps, c.expected_result, c.requirement_link, c.automation_spec,
       c.automation_title, c.sort_order
  FROM results res
  JOIN test_cases c ON c.id = res.test_case_id;

-- Rebuild results without ON DELETE CASCADE on test_case_id (SQLite
-- cannot alter a foreign key in place). Ids are kept, so attachments
-- still point at the same results.
CREATE TABLE results_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  test_case_id INTEGER NOT NULL REFERENCES test_cases(id),
  status TEXT NOT NULL
    CHECK (status IN ('passed', 'failed', 'blocked', 'skipped')),
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (run_id, test_case_id)
);
INSERT INTO results_new (id, run_id, test_case_id, status, note, created_at)
  SELECT id, run_id, test_case_id, status, note, created_at FROM results;
DROP TABLE results;
ALTER TABLE results_new RENAME TO results;
