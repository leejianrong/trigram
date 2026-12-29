-- TRI-8: users, posts, media. ADR-0004 fields (license, download_allowed, nullable price) are present from the start.
CREATE TABLE users (
  id           TEXT PRIMARY KEY,
  handle       TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE posts (
  id               TEXT PRIMARY KEY,
  owner_id         TEXT NOT NULL REFERENCES users(id),
  kind             TEXT NOT NULL CHECK (kind IN ('asset', 'world')),
  title            TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  description      TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 2000),
  license          TEXT NOT NULL CHECK (license IN ('CC0-1.0', 'CC-BY-4.0', 'CC-BY-SA-4.0', 'CC-BY-NC-4.0', 'ARR')),
  download_allowed INTEGER NOT NULL DEFAULT 0 CHECK (download_allowed IN (0, 1)),
  price_cents      INTEGER CHECK (price_cents IS NULL OR price_cents >= 0), -- unused until the store milestone
  currency         TEXT,
  status           TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'removed')),
  media_id         TEXT,           -- the current Media revision
  version          INTEGER NOT NULL DEFAULT 1, -- optimistic counter: a stale metadata write is rejected
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX posts_owner ON posts(owner_id, created_at);
CREATE INDEX posts_feed ON posts(status, created_at);

-- One row per uploaded revision. The original is immutable; optimized and poster keys fill in when the optimizer finishes.
CREATE TABLE media (
  id              TEXT PRIMARY KEY,
  post_id         TEXT NOT NULL REFERENCES posts(id),
  original_key    TEXT NOT NULL,
  optimized_key   TEXT,
  poster_key      TEXT,
  format          TEXT CHECK (format IS NULL OR format IN ('glb', 'glb-scene', 'spz')),
  format_version  INTEGER NOT NULL DEFAULT 1,
  bytes_original  INTEGER NOT NULL,
  bytes_optimized INTEGER,
  triangles       INTEGER,
  splats          INTEGER,
  error_code      TEXT,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX media_post ON media(post_id, created_at);
