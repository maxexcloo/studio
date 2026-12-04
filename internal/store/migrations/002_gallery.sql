ALTER TABLE media ADD COLUMN title TEXT NOT NULL DEFAULT '';
ALTER TABLE media ADD COLUMN notes TEXT NOT NULL DEFAULT '';
ALTER TABLE media ADD COLUMN verdict TEXT NOT NULL DEFAULT 'neutral' CHECK (verdict IN ('like','dislike','neutral'));

CREATE INDEX media_gallery ON media (account_id, (deleted_at IS NOT NULL), created_at, id);
CREATE INDEX media_set ON media (account_id, set_id, kind, deleted_at);
CREATE INDEX media_parent ON media (account_id, parent_id);

CREATE VIRTUAL TABLE media_search USING fts5(prompt, title, notes, content='media', content_rowid='id');
INSERT INTO media_search(media_search) VALUES ('rebuild');
CREATE TRIGGER media_search_insert AFTER INSERT ON media BEGIN
    INSERT INTO media_search(rowid,prompt,title,notes) VALUES (new.id,new.prompt,new.title,new.notes);
END;
CREATE TRIGGER media_search_delete AFTER DELETE ON media BEGIN
    INSERT INTO media_search(media_search,rowid,prompt,title,notes) VALUES ('delete',old.id,old.prompt,old.title,old.notes);
END;
CREATE TRIGGER media_search_update AFTER UPDATE OF prompt,title,notes ON media BEGIN
    INSERT INTO media_search(media_search,rowid,prompt,title,notes) VALUES ('delete',old.id,old.prompt,old.title,old.notes);
    INSERT INTO media_search(rowid,prompt,title,notes) VALUES (new.id,new.prompt,new.title,new.notes);
END;

CREATE TABLE media_verdicts (
    id INTEGER PRIMARY KEY,
    media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    previous TEXT NOT NULL
);
CREATE INDEX media_verdicts_item ON media_verdicts(media_id,id DESC);

CREATE TABLE gallery_views (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    name TEXT NOT NULL,
    filters TEXT NOT NULL CHECK (json_valid(filters)),
    PRIMARY KEY(account_id,id)
);

CREATE TABLE media_shares (
    id TEXT PRIMARY KEY,
    token_hash TEXT NOT NULL UNIQUE,
    media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL
);
CREATE INDEX media_shares_item ON media_shares(media_id);
