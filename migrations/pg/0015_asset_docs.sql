-- Postgres twin of migrations/0015_asset_docs.sql.
ALTER TABLE assets ADD COLUMN source_kind TEXT NOT NULL DEFAULT 'upload' CHECK (source_kind IN ('upload', 'doc'));
ALTER TABLE assets ADD COLUMN source_doc TEXT CHECK (source_doc IS NULL OR length(source_doc) <= 16384);

CREATE TABLE asset_docs (
  id         TEXT PRIMARY KEY,
  post_id    TEXT NOT NULL REFERENCES posts(id),
  version    INTEGER NOT NULL CHECK (version >= 1),
  owner_id   TEXT NOT NULL REFERENCES users(id),
  doc        TEXT NOT NULL CHECK (length(doc) <= 16384),
  media_id   TEXT NOT NULL REFERENCES media(id),
  status     TEXT NOT NULL CHECK (status IN ('pending', 'ok', 'failed')),
  error      TEXT,
  created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  updated_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  UNIQUE (post_id, version)
);
CREATE INDEX asset_docs_media ON asset_docs(media_id);
