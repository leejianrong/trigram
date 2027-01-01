-- Postgres twin of migrations/0016_sanctions.sql.
-- TRI-99 (79b): moderation roles, sanctions and preserved evidence (ADR-0015).

-- Who may moderate. Platform scope now; scope_type 'group' and scope_id are reserved for group moderators later. Agents never hold a role (the API refuses it).
CREATE TABLE user_roles (
  user_id    TEXT NOT NULL REFERENCES users(id),
  role       TEXT NOT NULL CHECK (role IN ('moderator')),
  scope_type TEXT NOT NULL DEFAULT 'platform' CHECK (scope_type IN ('platform', 'group')),
  scope_id   TEXT NOT NULL DEFAULT '',
  granted_by TEXT NOT NULL REFERENCES users(id),
  granted_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  revoked_at TEXT,
  UNIQUE (user_id, role, scope_type, scope_id)
);

-- A sanction is active while revoked_at IS NULL and now is inside [starts_at, ends_at). A suspension always ends; a ban never does (until revoked); a warning may do either.
CREATE TABLE sanctions (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id),
  kind       TEXT NOT NULL CHECK (kind IN ('warn', 'suspend', 'ban')),
  reason     TEXT NOT NULL CHECK (length(reason) BETWEEN 1 AND 500),
  report_id  TEXT REFERENCES reports(id),
  starts_at  TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  ends_at    TEXT,
  issued_by  TEXT NOT NULL,
  revoked_at TEXT,
  revoked_by TEXT,
  note       TEXT NOT NULL DEFAULT '',
  CHECK (kind <> 'suspend' OR ends_at IS NOT NULL),
  CHECK (kind <> 'ban' OR ends_at IS NULL)
);
CREATE INDEX sanctions_user ON sanctions(user_id, revoked_at);

-- Metadata snapshot of a reported target, written before any delivered file is deleted. Never media bytes. sha256 is of the canonical (sorted-key) JSON in snapshot.
-- retain_until is provisional (worker/limits.ts EVIDENCE_RETAIN_DAYS); a scheduler tick deletes rows past it.
CREATE TABLE evidence (
  id           TEXT PRIMARY KEY,
  report_id    TEXT NOT NULL REFERENCES reports(id),
  target_type  TEXT NOT NULL,
  target_id    TEXT NOT NULL,
  sha256       TEXT NOT NULL,
  snapshot     TEXT NOT NULL,
  created_at   TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  retain_until TEXT NOT NULL
);
CREATE INDEX evidence_report ON evidence(report_id);
CREATE INDEX evidence_retain ON evidence(retain_until);

-- Posts hidden by a ban carry the sanction id, so revoking that ban restores exactly those posts and no others.
ALTER TABLE posts ADD COLUMN hidden_by_sanction_id TEXT;
-- A delivery that finished while its owner was suspended or banned stays a draft with this flag; the scheduler tick publishes it once no sanction is in force.
ALTER TABLE posts ADD COLUMN held_for_sanction INTEGER NOT NULL DEFAULT 0 CHECK (held_for_sanction IN (0, 1));
