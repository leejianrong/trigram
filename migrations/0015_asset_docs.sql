-- TRI-102: assets authored as a source document (ADR-0012 addendum "Asset source documents"). The optimizer pod compiles the document into the asset's glb;
-- the source stays on the version so it can be edited and remixed. `assets` rows are the versions (migration 0011), so the columns live there.
ALTER TABLE assets ADD COLUMN source_kind TEXT NOT NULL DEFAULT 'upload' CHECK (source_kind IN ('upload', 'doc')); -- 'doc': made from a source document
ALTER TABLE assets ADD COLUMN source_doc TEXT CHECK (source_doc IS NULL OR length(source_doc) <= 16384);          -- the normalised document (worker/validate/assetDoc.ts)

-- A saved document and its compile. An asset row only exists once a compile succeeded, so the document (and a pending or failed compile) is kept here.
-- `media_id` is the media row the compile fills; its original is the document JSON in the private bucket. Versions are never updated, except the compile status.
CREATE TABLE asset_docs (
  id         TEXT PRIMARY KEY,
  post_id    TEXT NOT NULL REFERENCES posts(id),
  version    INTEGER NOT NULL CHECK (version >= 1),
  owner_id   TEXT NOT NULL REFERENCES users(id),
  doc        TEXT NOT NULL CHECK (length(doc) <= 16384),
  media_id   TEXT NOT NULL REFERENCES media(id),
  status     TEXT NOT NULL CHECK (status IN ('pending', 'ok', 'failed')),
  error      TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (post_id, version)
);
CREATE INDEX asset_docs_media ON asset_docs(media_id);
