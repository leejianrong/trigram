-- Postgres twin of migrations/0014_reports_any_target.sql.
-- TRI-98 (79a): one polymorphic report table. Any of post, asset, comment or user can be reported; one report per (target, reporter).
-- The table is rebuilt the same way as on SQLite; existing rows carry over as target_type 'post' (target_id = the old post_id).
CREATE TABLE reports_new (
  id              TEXT PRIMARY KEY,
  target_type     TEXT NOT NULL CHECK (target_type IN ('post', 'asset', 'comment', 'user')),
  target_id       TEXT NOT NULL,
  reporter_id     TEXT NOT NULL REFERENCES users(id),
  reason          TEXT NOT NULL CHECK (reason IN ('illegal', 'sexual', 'violence', 'hate', 'copyright', 'spam', 'other')),
  note            TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  status          TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'actioned', 'dismissed')),
  created_at      TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  resolved_at     TEXT,
  resolved_by     TEXT,
  resolution_note TEXT,
  UNIQUE (target_type, target_id, reporter_id)
);
INSERT INTO reports_new (id, target_type, target_id, reporter_id, reason, note, status, created_at, resolved_at, resolved_by, resolution_note)
  SELECT id, 'post', post_id, reporter_id, reason, note, status, created_at, resolved_at, resolved_by, resolution_note FROM reports;
DROP TABLE reports;
ALTER TABLE reports_new RENAME TO reports;
CREATE INDEX reports_queue ON reports(status, created_at);
CREATE INDEX reports_target ON reports(target_type, target_id);

-- A reported comment is hidden, not deleted: the row stays for the audit trail and the reader skips it.
ALTER TABLE comments ADD COLUMN hidden_at TEXT;
