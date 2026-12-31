-- TRI-63: remix (fork) a world with lineage (ADR-0012 #6). A remix is a new draft world whose scene starts as a copy of the source's compiled scene.
-- forked_from_version is the source scene version that was copied. root_post is the first world in the chain (NULL for an original).
-- remix_allowed is the owner's switch: it can only further restrict. The licence decides first (CC0, CC-BY and CC-BY-SA allow remixing; NC and ARR never do), see worker/api/remix.ts.
-- sa_locked: the source was CC-BY-SA, so this remix cannot move to a non-SA licence (ADR-0014 caveat: no enforcement beyond that).
ALTER TABLE posts ADD COLUMN forked_from_post TEXT REFERENCES posts(id);
ALTER TABLE posts ADD COLUMN forked_from_version INTEGER;
ALTER TABLE posts ADD COLUMN lineage_depth INTEGER NOT NULL DEFAULT 0;
ALTER TABLE posts ADD COLUMN root_post TEXT;
ALTER TABLE posts ADD COLUMN remix_allowed INTEGER NOT NULL DEFAULT 1;
ALTER TABLE posts ADD COLUMN sa_locked INTEGER NOT NULL DEFAULT 0;
CREATE INDEX posts_forked_from ON posts(forked_from_post) WHERE forked_from_post IS NOT NULL;
