-- Caserra schema, migration 006: job integrity (architecture QA review
-- ARCH-04/05/06).
--
-- 1. automation_runs records mapping counts and evidence completeness at
--    job level, so a run with no matched cases or failed evidence
--    storage is visible even when there is no result to attach to.
-- 2. automation_runs.run_id becomes NOT NULL UNIQUE: one job always owns
--    exactly one run. Orphan jobs without a run and duplicate jobs for
--    one run (only possible via direct SQL) are removed, keeping the
--    earliest job per run.
-- 3. results gains a composite foreign key to run_cases, so a result can
--    only exist for a case that is part of the run's snapshot. Missing
--    snapshot rows for legacy results are backfilled from the case as it
--    is now (same best-effort rule as migration 005).

-- Backfill snapshot rows for any result pair not yet in run_cases.
INSERT OR IGNORE INTO run_cases
  (run_id, test_case_id, case_version, title, description, priority, preconditions,
   steps, expected_result, requirement_link, automation_spec, automation_title, sort_order)
SELECT res.run_id, c.id, c.version, c.title, c.description, c.priority, c.preconditions,
       c.steps, c.expected_result, c.requirement_link, c.automation_spec,
       c.automation_title, c.sort_order
  FROM results res
  JOIN test_cases c ON c.id = res.test_case_id;

CREATE TABLE results_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL,
  test_case_id INTEGER NOT NULL,
  status TEXT NOT NULL
    CHECK (status IN ('passed', 'failed', 'blocked', 'skipped')),
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (run_id, test_case_id),
  FOREIGN KEY (run_id, test_case_id)
    REFERENCES run_cases (run_id, test_case_id) ON DELETE CASCADE
);
INSERT INTO results_new (id, run_id, test_case_id, status, note, created_at)
  SELECT id, run_id, test_case_id, status, note, created_at FROM results;
DROP TABLE results;
ALTER TABLE results_new RENAME TO results;

DELETE FROM automation_runs WHERE run_id IS NULL;
DELETE FROM automation_runs
 WHERE id NOT IN (SELECT MIN(id) FROM automation_runs GROUP BY run_id);

CREATE TABLE automation_runs_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  suite_id INTEGER NOT NULL REFERENCES suites(id) ON DELETE CASCADE,
  run_id INTEGER NOT NULL UNIQUE REFERENCES runs(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'in_progress'
    CHECK (status IN ('in_progress', 'completed', 'failed')),
  error TEXT NOT NULL DEFAULT '',
  mapped_count INTEGER NOT NULL DEFAULT 0,
  missing_count INTEGER NOT NULL DEFAULT 0,
  unmatched_count INTEGER NOT NULL DEFAULT 0,
  ambiguous_count INTEGER NOT NULL DEFAULT 0,
  evidence_error TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  finished_at TEXT
);
INSERT INTO automation_runs_new
  (id, suite_id, run_id, status, error, created_at, finished_at)
  SELECT id, suite_id, run_id, status, error, created_at, finished_at
    FROM automation_runs;
DROP TABLE automation_runs;
ALTER TABLE automation_runs_new RENAME TO automation_runs;

CREATE INDEX IF NOT EXISTS idx_automation_runs_suite
  ON automation_runs (suite_id);
