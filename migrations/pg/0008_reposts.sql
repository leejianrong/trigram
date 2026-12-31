-- Postgres twin of migrations/0008_reposts.sql.
-- TRI-62: reposts. A repost is a REFERENCE to a post plus an optional quote: no media is copied, so the original's licence and credit are untouched (ADR-0014).
-- One row per (user, post), so a repeated tap cannot double count; the quote is plain text, rendered with textContent.
CREATE TABLE reposts (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id),
  post_id    TEXT NOT NULL REFERENCES posts(id),
  quote      TEXT NOT NULL DEFAULT '' CHECK (length(quote) <= 280),
  created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  UNIQUE (user_id, post_id)
);
CREATE INDEX reposts_post ON reposts(post_id);
CREATE INDEX reposts_user ON reposts(user_id, created_at);
