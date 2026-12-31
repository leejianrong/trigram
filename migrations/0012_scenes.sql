-- TRI-68: scene documents and their compile results (ADR-0012 #4-#6). A world post has immutable scene versions; publishing one compiles it in the optimizer pod.
-- The doc is the normalised scene JSON (worker/validate/scene.ts), at most 256 KB. Versions are never updated: an edit is a new row.
CREATE TABLE scenes (
  id         TEXT PRIMARY KEY,
  post_id    TEXT NOT NULL REFERENCES posts(id),
  version    INTEGER NOT NULL CHECK (version >= 1),
  owner_id   TEXT NOT NULL REFERENCES users(id),
  doc        TEXT NOT NULL CHECK (length(doc) <= 262144),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (post_id, version)
);

-- One compile per scene version. `media_id` is the media row the compile fills (its original is the scene JSON in the private bucket);
-- `report` is the compile report (budgets, draw calls, credits, licences) and `error` the typed failure, both JSON.
CREATE TABLE scene_compiles (
  scene_id   TEXT PRIMARY KEY REFERENCES scenes(id),
  media_id   TEXT NOT NULL REFERENCES media(id),
  status     TEXT NOT NULL CHECK (status IN ('pending', 'ok', 'failed')),
  error      TEXT,
  report     TEXT,
  licence_defaulted INTEGER NOT NULL DEFAULT 0 CHECK (licence_defaulted IN (0, 1)),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX scene_compiles_media ON scene_compiles(media_id);
