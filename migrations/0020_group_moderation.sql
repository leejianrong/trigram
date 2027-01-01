-- TRI-110 (78c): group moderation (ADR-0016, docs/groups.md). Three things, all group-scope and reversible; a platform takedown (posts.status = 'removed') is separate and always wins.
-- 1. A group moderator hides a post from the group's feed, the group's profile grid and global ranking. NULL = not hidden. The row and its files stay.
ALTER TABLE posts ADD COLUMN group_hidden_at TEXT;
ALTER TABLE posts ADD COLUMN group_hidden_by TEXT REFERENCES users(id);
ALTER TABLE posts ADD COLUMN group_hidden_reason TEXT;
-- 2. A group-level posting ban per member. NULL = not banned; a time in the future = banned until then (it lifts by itself); 9999-12-31T00:00:00Z = until lifted.
ALTER TABLE memberships ADD COLUMN posting_banned_until TEXT;
ALTER TABLE memberships ADD COLUMN posting_banned_by TEXT REFERENCES users(id);
ALTER TABLE memberships ADD COLUMN ban_reason TEXT;
-- 3. The group's audit log: what an owner or moderator did, to what, and why. Rows are never updated.
CREATE TABLE group_log (
  id          TEXT PRIMARY KEY,
  group_id    TEXT NOT NULL REFERENCES groups(id),
  actor_id    TEXT NOT NULL REFERENCES users(id),
  action      TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id   TEXT NOT NULL,
  note        TEXT NOT NULL DEFAULT '',
  at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX group_log_group_at ON group_log(group_id, at);
