-- Postgres twin of migrations/0003_tags.sql. TEXT holding JSON, like SQLite, so one handler reads both.
ALTER TABLE posts ADD COLUMN tags TEXT NOT NULL DEFAULT '[]';
