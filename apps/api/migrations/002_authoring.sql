-- Caserra schema, migration 002 (M2: authoring).
-- Adds a requirement/story link and an explicit case order per suite.
-- Applied once via the schema_migrations table in db.ts; re-running is safe.

ALTER TABLE test_cases ADD COLUMN requirement_link TEXT NOT NULL DEFAULT '';
ALTER TABLE test_cases ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0;

-- Keep existing cases in creation order.
UPDATE test_cases SET sort_order = id;

CREATE INDEX IF NOT EXISTS idx_test_cases_suite_order
  ON test_cases (suite_id, sort_order);
