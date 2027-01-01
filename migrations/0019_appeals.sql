-- TRI-100 (79c): appeals (docs/moderation.md). One appeal per sanction, or one per takedown report. Exactly one of sanction_id / report_id is set.
-- The decider is never the person who acted (worker/api/appeals.ts); decided_by is a user id (the operator key acts as the first allowlisted id).
CREATE TABLE appeals (
  id            TEXT PRIMARY KEY,
  sanction_id   TEXT UNIQUE REFERENCES sanctions(id),
  report_id     TEXT UNIQUE REFERENCES reports(id),
  user_id       TEXT NOT NULL REFERENCES users(id),
  text          TEXT NOT NULL CHECK (length("text") BETWEEN 1 AND 1000),
  status        TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'upheld', 'overturned')),
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  decided_by    TEXT,
  decided_at    TEXT,
  decision_note TEXT,
  CHECK ((sanction_id IS NOT NULL AND report_id IS NULL) OR (sanction_id IS NULL AND report_id IS NOT NULL))
);
CREATE INDEX appeals_queue ON appeals(status, created_at);
CREATE INDEX appeals_user ON appeals(user_id, created_at);
-- The audit log view filters by actor, action and target (GET /admin/log); the existing index covers target_type + target_id.
CREATE INDEX moderation_log_at ON moderation_log(at, id);
