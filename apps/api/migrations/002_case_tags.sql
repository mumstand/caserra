-- Caserra schema, migration 002: Playwright case ID tags.
--
-- Automation runs can record a Playwright test on a case through a case
-- ID tag such as @CAS-12 (see caseTags.ts). A tag that names a case ID
-- of the run's project that is not in the run (a typo, an archived case,
-- a case of another suite) records nothing; the job counts those IDs so
-- the run page can say so.

ALTER TABLE automation_runs
  ADD COLUMN IF NOT EXISTS unknown_tag_count INTEGER NOT NULL DEFAULT 0;
