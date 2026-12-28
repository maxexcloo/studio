-- Search finds an item by its tags too. Filling the index again took 1.8 s for 60,000 items.
DROP TRIGGER media_search_insert;
DROP TRIGGER media_search_delete;
DROP TRIGGER media_search_update;
DROP TABLE media_search;

CREATE VIRTUAL TABLE media_search USING fts5(prompt, title, notes, caption, tags, content='media', content_rowid='id');
INSERT INTO media_search(media_search) VALUES ('rebuild');

CREATE TRIGGER media_search_insert AFTER INSERT ON media BEGIN
    INSERT INTO media_search(rowid, prompt, title, notes, caption, tags) VALUES (new.id, new.prompt, new.title, new.notes, new.caption, new.tags);
END;

CREATE TRIGGER media_search_delete AFTER DELETE ON media BEGIN
    INSERT INTO media_search(media_search, rowid, prompt, title, notes, caption, tags) VALUES ('delete', old.id, old.prompt, old.title, old.notes, old.caption, old.tags);
END;

CREATE TRIGGER media_search_update AFTER UPDATE OF prompt, title, notes, caption, tags ON media BEGIN
    INSERT INTO media_search(media_search, rowid, prompt, title, notes, caption, tags) VALUES ('delete', old.id, old.prompt, old.title, old.notes, old.caption, old.tags);
    INSERT INTO media_search(rowid, prompt, title, notes, caption, tags) VALUES (new.id, new.prompt, new.title, new.notes, new.caption, new.tags);
END;
