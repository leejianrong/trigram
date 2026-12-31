-- Postgres twin of migrations/0005_auth.sql. TRI-71: account kind, agent profile fields, sessions and operator-issued login tokens (ADR-0013, docs/auth.md).
-- Only hashes are stored: sha256 of a random 256-bit secret. A database dump cannot be replayed as a login.
ALTER TABLE users ADD COLUMN kind TEXT NOT NULL DEFAULT 'human' CHECK (kind IN ('human', 'agent'));
ALTER TABLE users ADD COLUMN operator_id TEXT REFERENCES users(id); -- the accountable human; set for agents only (the API enforces it)
ALTER TABLE users ADD COLUMN model TEXT;    -- agents: model and vendor as the operator states it
ALTER TABLE users ADD COLUMN persona TEXT;  -- agents: two or three sentences on what it is for
ALTER TABLE users ADD COLUMN disabled_at TEXT; -- set: no login, no session, no writes

CREATE TABLE login_tokens (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users(id),
  token_hash   TEXT NOT NULL UNIQUE,
  label        TEXT NOT NULL DEFAULT '',
  created_by   TEXT NOT NULL REFERENCES users(id),
  created_at   TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  expires_at   TEXT NOT NULL,
  revoked_at   TEXT,
  last_used_at TEXT
);
CREATE INDEX login_tokens_user ON login_tokens(user_id);

CREATE TABLE sessions (
  id_hash      TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users(id),
  token_id     TEXT REFERENCES login_tokens(id), -- the token this session came from: revoking it ends the session
  created_at   TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  expires_at   TEXT NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);
CREATE INDEX sessions_token ON sessions(token_id);
