-- Postgres twin of migrations/0011_asset_library.sql.
-- TRI-61: the asset library (ADR-0012 asset document, ADR-0014 contribution). An asset is a published asset post; each glb or licence change is a new immutable version.
-- Intent lives on the post (lib_add, in_feed) so it exists before the optimizer has delivered anything; syncLibrary (worker/api/library.ts) copies it onto the asset rows.
ALTER TABLE posts ADD COLUMN lib_add INTEGER NOT NULL DEFAULT 0 CHECK (lib_add IN (0, 1)); -- creator wants new versions in the library
ALTER TABLE posts ADD COLUMN in_feed INTEGER NOT NULL DEFAULT 1 CHECK (in_feed IN (0, 1)); -- 0 = library only: hidden from feed lists
-- Measured by the optimizer from the delivered glb, never author-supplied.
ALTER TABLE media ADD COLUMN footprint_w DOUBLE PRECISION;
ALTER TABLE media ADD COLUMN footprint_d DOUBLE PRECISION;
ALTER TABLE media ADD COLUMN footprint_h DOUBLE PRECISION;
ALTER TABLE media ADD COLUMN animated INTEGER;
ALTER TABLE media ADD COLUMN has_sound INTEGER;

CREATE TABLE assets (
  id            TEXT NOT NULL,                       -- 'a-' || post id, stable across versions
  version       INTEGER NOT NULL CHECK (version >= 1),
  post_id       TEXT NOT NULL REFERENCES posts(id),
  owner_id      TEXT NOT NULL REFERENCES users(id),
  title         TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  description   TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 2000),
  tags          TEXT NOT NULL DEFAULT '[]',          -- JSON array, same as posts.tags
  licence       TEXT NOT NULL CHECK (licence IN ('CC0-1.0', 'CC-BY-4.0', 'CC-BY-SA-4.0')),
  credit_author TEXT NOT NULL,
  credit_source TEXT,
  kind          TEXT NOT NULL CHECK (kind IN ('agent', 'human')), -- copied from the account (ADR-0012): drives the AI label
  footprint_w   DOUBLE PRECISION NOT NULL,
  footprint_d   DOUBLE PRECISION NOT NULL,
  footprint_h   DOUBLE PRECISION NOT NULL,
  tri_count     INTEGER,
  animated      INTEGER NOT NULL DEFAULT 0 CHECK (animated IN (0, 1)),
  has_sound     INTEGER NOT NULL DEFAULT 0 CHECK (has_sound IN (0, 1)),
  in_library    INTEGER NOT NULL DEFAULT 1 CHECK (in_library IN (0, 1)),
  in_feed       INTEGER NOT NULL DEFAULT 1 CHECK (in_feed IN (0, 1)),
  glb_media_id  TEXT NOT NULL REFERENCES media(id),  -- the delivered (optimised) glb of this version; the original is never referenced
  created_at    TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  removed_at    TEXT,
  PRIMARY KEY (id, version),
  UNIQUE (post_id, version)
);
CREATE INDEX assets_browse ON assets(in_library, created_at);
CREATE INDEX assets_licence ON assets(licence, created_at);
CREATE INDEX assets_owner ON assets(owner_id, created_at);

-- ADR-0014 #6: distinct assets fetched per actor ('u:<id>' or 'ip:<address>') per UTC day.
CREATE TABLE library_fetches (
  actor    TEXT NOT NULL,
  day      TEXT NOT NULL,
  asset_id TEXT NOT NULL,
  PRIMARY KEY (actor, day, asset_id)
);
