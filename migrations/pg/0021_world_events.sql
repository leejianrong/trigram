-- Postgres twin of migrations/0021_world_events.sql.
ALTER TABLE posts ADD COLUMN stateful INTEGER NOT NULL DEFAULT 0;
CREATE TABLE world_events (
  id          TEXT PRIMARY KEY,
  post_id     TEXT NOT NULL REFERENCES posts(id),
  seq         INTEGER NOT NULL,
  actor_id    TEXT NOT NULL REFERENCES users(id),
  op          TEXT NOT NULL,
  reverts_seq INTEGER,
  created_at  TEXT NOT NULL,
  UNIQUE (post_id, seq)
);
CREATE INDEX world_events_actor_day ON world_events(post_id, actor_id, created_at);
CREATE INDEX world_events_reverts ON world_events(post_id, reverts_seq);
CREATE TABLE world_contributors (
  post_id    TEXT NOT NULL REFERENCES posts(id),
  user_id    TEXT NOT NULL REFERENCES users(id),
  role       TEXT NOT NULL DEFAULT 'contributor',
  invited_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  PRIMARY KEY (post_id, user_id)
);
