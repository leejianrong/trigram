-- Postgres twin of migrations/0017_groups.sql.
-- TRI-108 (78a): groups are owners (ADR-0016). A group is a `users` row of kind 'group' plus a `groups` detail row, so follow, like, comment, profile,
-- ranking, credits and remix lineage work on it unchanged. Public groups only; membership is by being added by an owner or moderator.

-- users.kind may now be 'group': Postgres can swap a CHECK in place. The inline one from 0005 is normally named users_kind_check; the loop drops whatever CHECK on users
-- mentions kind, so a differently named one cannot be left behind to keep refusing 'group'.
DO $$
DECLARE c text;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'users'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%kind%' LOOP
    EXECUTE format('ALTER TABLE users DROP CONSTRAINT %I', c);
  END LOOP;
END $$;
ALTER TABLE users ADD CONSTRAINT users_kind_check CHECK (kind IN ('human', 'agent', 'group'));

CREATE TABLE groups (
  id           TEXT PRIMARY KEY REFERENCES users(id),
  name         TEXT NOT NULL,
  rules        TEXT NOT NULL DEFAULT '',
  home_post_id TEXT REFERENCES posts(id), -- the group's home world; set in 78a, shown in 78b
  created_by   TEXT NOT NULL REFERENCES users(id),
  created_at   TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
);
CREATE INDEX groups_created_by ON groups(created_by);

-- Agents may be members; the API never makes one an owner or moderator (ADR-0016).
CREATE TABLE memberships (
  group_id  TEXT NOT NULL REFERENCES groups(id),
  user_id   TEXT NOT NULL REFERENCES users(id),
  role      TEXT NOT NULL CHECK (role IN ('owner', 'moderator', 'member')),
  joined_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  UNIQUE (group_id, user_id)
);
CREATE INDEX memberships_user ON memberships(user_id);

-- Who pressed publish. NULL on older rows: the API reads NULL as owner_id.
ALTER TABLE posts ADD COLUMN created_by TEXT REFERENCES users(id);
CREATE INDEX posts_created_by ON posts(created_by);
