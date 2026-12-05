-- Caserra schema, migration 003 (M3: evidence attachments).
-- Files live on disk under the uploads directory (CASERRA_UPLOADS_DIR,
-- default data/uploads); this table holds only metadata.
-- Applied once via the schema_migrations table in db.ts.

CREATE TABLE IF NOT EXISTS attachments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  result_id INTEGER NOT NULL REFERENCES results(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  stored_name TEXT NOT NULL,
  mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
  size INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_attachments_result ON attachments (result_id);
