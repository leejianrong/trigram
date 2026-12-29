-- TRI-9: what the creator said they were uploading, and when the bytes arrived in the private bucket.
ALTER TABLE media ADD COLUMN filename TEXT NOT NULL DEFAULT '';
ALTER TABLE media ADD COLUMN content_type TEXT;
ALTER TABLE media ADD COLUMN uploaded_at TEXT;
