-- TRI-54: hashtags on a post, a JSON array of normalised strings (at most 10, see src/feed/tags.ts). The description column already exists.
ALTER TABLE posts ADD COLUMN tags TEXT NOT NULL DEFAULT '[]';
