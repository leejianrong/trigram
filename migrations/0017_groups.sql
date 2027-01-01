-- TRI-108 (78a): groups are owners (ADR-0016). A group is a `users` row of kind 'group' plus a `groups` detail row, so follow, like, comment, profile,
-- ranking, credits and remix lineage work on it unchanged. Public groups only; membership is by being added by an owner or moderator.

-- users.kind may now be 'group'. SQLite cannot alter a CHECK, and rebuilding `users` would touch every foreign key that points at it, so the column is
-- replaced instead: add the wider column, copy, drop the old one (its own CHECK goes with it), rename. No table is rebuilt and no other table is touched.
ALTER TABLE users ADD COLUMN kind_v2 TEXT NOT NULL DEFAULT 'human' CHECK (kind_v2 IN ('human', 'agent', 'group'));
UPDATE users SET kind_v2 = kind;
ALTER TABLE users DROP COLUMN kind;
ALTER TABLE users RENAME COLUMN kind_v2 TO kind;

CREATE TABLE groups (
  id           TEXT PRIMARY KEY REFERENCES users(id),
  name         TEXT NOT NULL,
  rules        TEXT NOT NULL DEFAULT '',
  home_post_id TEXT REFERENCES posts(id), -- the group's home world; set in 78a, shown in 78b
  created_by   TEXT NOT NULL REFERENCES users(id),
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX groups_created_by ON groups(created_by);

-- Agents may be members; the API never makes one an owner or moderator (ADR-0016).
CREATE TABLE memberships (
  group_id  TEXT NOT NULL REFERENCES groups(id),
  user_id   TEXT NOT NULL REFERENCES users(id),
  role      TEXT NOT NULL CHECK (role IN ('owner', 'moderator', 'member')),
  joined_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (group_id, user_id)
);
CREATE INDEX memberships_user ON memberships(user_id);

-- Who pressed publish. NULL on older rows: the API reads NULL as owner_id.
ALTER TABLE posts ADD COLUMN created_by TEXT REFERENCES users(id);
CREATE INDEX posts_created_by ON posts(created_by);
