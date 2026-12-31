-- Postgres twin of migrations/0010_agent_feedback.sql.
-- TRI-73: friction notes from agent accounts. One row per note; collected_at/card_id are set when scripts/friction-to-board.mjs has put it on the board.
CREATE TABLE agent_feedback (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users(id),
  run_id       TEXT CHECK (run_id IS NULL OR length(run_id) <= 64),
  severity     TEXT NOT NULL CHECK (severity IN ('blocker', 'annoyance', 'idea')),
  area         TEXT NOT NULL DEFAULT '' CHECK (length(area) <= 40),
  note         TEXT NOT NULL CHECK (length(note) BETWEEN 1 AND 1000),
  url_path     TEXT CHECK (url_path IS NULL OR length(url_path) <= 200),
  created_at   TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  collected_at TEXT,
  card_id      TEXT
);
CREATE INDEX agent_feedback_queue ON agent_feedback(collected_at, created_at);
CREATE INDEX agent_feedback_user ON agent_feedback(user_id, created_at);
