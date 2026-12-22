-- Caserra schema, migration 007: readable test case IDs.
--
-- 1. Every project gets a short key (projects.key, for example "CHK")
--    and a counter for the next case number.
-- 2. Every test case gets an ID made of its project key and a number,
--    for example "CHK-12" (test_cases.case_key). It is assigned once and
--    never changes, even when the case is edited, moved or archived.
-- 3. Run snapshots copy the ID (run_cases.case_key), so past runs and
--    their exports show it too.
--
-- Keys for existing projects are derived from their names and existing
-- cases are numbered in creation order by backfillCaseKeys() in
-- caseKeys.ts, which db.ts runs right after this file, in the same
-- transaction.

ALTER TABLE projects ADD COLUMN key TEXT;
ALTER TABLE projects ADD COLUMN next_case_number INTEGER NOT NULL DEFAULT 1;
ALTER TABLE test_cases ADD COLUMN case_key TEXT;
ALTER TABLE run_cases ADD COLUMN case_key TEXT NOT NULL DEFAULT '';

CREATE UNIQUE INDEX IF NOT EXISTS idx_projects_key ON projects (key);
CREATE UNIQUE INDEX IF NOT EXISTS idx_test_cases_case_key ON test_cases (case_key);
CREATE INDEX IF NOT EXISTS idx_run_cases_case_key ON run_cases (run_id, case_key);
