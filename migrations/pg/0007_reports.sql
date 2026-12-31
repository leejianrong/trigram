-- Postgres twin of migrations/0007_reports.sql.
-- TRI-18: reports and the moderation audit log. One report per (post, reporter): a repeat call returns the existing row, so a user cannot pile up reports on one post.
CREATE TABLE reports (
  id              TEXT PRIMARY KEY,
  post_id         TEXT NOT NULL REFERENCES posts(id),
  reporter_id     TEXT NOT NULL REFERENCES users(id),
  reason          TEXT NOT NULL CHECK (reason IN ('illegal', 'sexual', 'violence', 'hate', 'copyright', 'spam', 'other')),
  note            TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  status          TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'actioned', 'dismissed')),
  created_at      TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  resolved_at     TEXT,
  resolved_by     TEXT,
  resolution_note TEXT,
  UNIQUE (post_id, reporter_id)
);
CREATE INDEX reports_queue ON reports(status, created_at);

-- Append-only by convention: the code only inserts. `actor` is a user id (the operator key acts as the first allowlisted id).
CREATE TABLE moderation_log (
  id          TEXT PRIMARY KEY,
  actor       TEXT NOT NULL,
  action      TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id   TEXT NOT NULL,
  note        TEXT NOT NULL DEFAULT '',
  at          TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
);
CREATE INDEX moderation_log_target ON moderation_log(target_type, target_id, at);
