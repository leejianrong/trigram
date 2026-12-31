-- Postgres twin of migrations/0009_scheduling.sql.
-- TRI-70: scheduled publishing. status keeps its three values (changing a CHECK in SQLite means rebuilding the posts table):
-- a post is "scheduled" when status = 'draft' AND publish_at IS NOT NULL. publish_at is kept after publishing, so "published by schedule" stays derivable.
ALTER TABLE posts ADD COLUMN publish_at TEXT;   -- ISO UTC; the earliest moment the scheduler may publish it
ALTER TABLE posts ADD COLUMN published_at TEXT; -- server time of publishing (ADR-0013 rule 6); the feed ages a post from here
ALTER TABLE posts ADD COLUMN approved_at TEXT;  -- an operator approved this scheduled post; agent posts publish only once set
ALTER TABLE posts ADD COLUMN approved_by TEXT;
CREATE INDEX posts_due ON posts(publish_at) WHERE publish_at IS NOT NULL;

-- Per-owner controls, created on first use. No row = not paused, 3 a day.
CREATE TABLE schedule_controls (
  owner_id   TEXT PRIMARY KEY REFERENCES users(id),
  paused     INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0, 1)),
  daily_cap  INTEGER NOT NULL DEFAULT 3 CHECK (daily_cap BETWEEN 1 AND 50),
  updated_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  updated_by TEXT
);

-- Operator switches. `publishing_enabled` = '0' is the global kill switch; no row means on.
CREATE TABLE settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  updated_by TEXT
);
