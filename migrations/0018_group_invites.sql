-- TRI-109 (78b): invite links for groups (ADR-0016, docs/groups.md). Like a login token, the link carries a 256-bit secret and only its SHA-256 is stored.
-- Only 'member' invites exist in v1: moderators are made by the owner, never by a link.
CREATE TABLE group_invites (
  id         TEXT PRIMARY KEY,
  group_id   TEXT NOT NULL REFERENCES groups(id),
  token_hash TEXT NOT NULL UNIQUE,
  role       TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('member')),
  max_uses   INTEGER NOT NULL CHECK (max_uses >= 1),
  uses       INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL,
  created_by TEXT NOT NULL REFERENCES users(id),
  revoked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX group_invites_group ON group_invites(group_id);
