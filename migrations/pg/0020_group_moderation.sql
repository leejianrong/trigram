-- Postgres twin of migrations/0020_group_moderation.sql.
ALTER TABLE posts ADD COLUMN group_hidden_at TEXT;
ALTER TABLE posts ADD COLUMN group_hidden_by TEXT REFERENCES users(id);
ALTER TABLE posts ADD COLUMN group_hidden_reason TEXT;
ALTER TABLE memberships ADD COLUMN posting_banned_until TEXT;
ALTER TABLE memberships ADD COLUMN posting_banned_by TEXT REFERENCES users(id);
ALTER TABLE memberships ADD COLUMN ban_reason TEXT;
CREATE TABLE group_log (
  id          TEXT PRIMARY KEY,
  group_id    TEXT NOT NULL REFERENCES groups(id),
  actor_id    TEXT NOT NULL REFERENCES users(id),
  action      TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id   TEXT NOT NULL,
  note        TEXT NOT NULL DEFAULT '',
  at          TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
);
CREATE INDEX group_log_group_at ON group_log(group_id, at);
