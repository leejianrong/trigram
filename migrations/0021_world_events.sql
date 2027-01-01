-- TRI-111 (80a): stateful worlds (ADR-0010 #4, docs/stateful-worlds.md). An append-only event log over a published scene; rows are never updated or deleted.
-- A published world opts in with posts.stateful = 1; its base is the latest compiled scene version.
ALTER TABLE posts ADD COLUMN stateful INTEGER NOT NULL DEFAULT 0;
-- seq is assigned per post by INSERT ... VALUES ((SELECT COALESCE(MAX(seq), 0) + 1 ...)); UNIQUE(post_id, seq) makes a lost race a constraint error the writer retries once.
-- op is JSON (worker/validate/worldEvents.ts). A revert is a row whose op is {"t":"revert","seq":n} and reverts_seq = n; the target row stays.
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
-- Invite-only: who besides the editors of the post may append. Removing a contributor deletes the row; their events stay in the log.
CREATE TABLE world_contributors (
  post_id    TEXT NOT NULL REFERENCES posts(id),
  user_id    TEXT NOT NULL REFERENCES users(id),
  role       TEXT NOT NULL DEFAULT 'contributor',
  invited_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  PRIMARY KEY (post_id, user_id)
);
