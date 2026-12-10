-- Deleting an item removes its pending Taste work, found by index.
DROP TRIGGER taste_dirty_media_insert;
DROP TRIGGER taste_dirty_media_update;
DROP TRIGGER taste_dirty_rating_insert;
CREATE TABLE taste_dirty_new (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    PRIMARY KEY (account_id, media_id)
);
INSERT INTO taste_dirty_new SELECT account_id, media_id FROM taste_dirty WHERE media_id IN (SELECT id FROM media);
DROP TABLE taste_dirty;
ALTER TABLE taste_dirty_new RENAME TO taste_dirty;
CREATE INDEX taste_dirty_media ON taste_dirty(media_id);
CREATE TRIGGER taste_dirty_media_insert AFTER INSERT ON media BEGIN
    INSERT INTO taste_dirty VALUES (new.account_id, new.id) ON CONFLICT DO NOTHING;
END;
CREATE TRIGGER taste_dirty_media_update AFTER UPDATE OF prompt,title,path,verdict,deleted_at,caption,tags ON media
WHEN new.deleted_at IS NULL BEGIN
    INSERT INTO taste_dirty VALUES (new.account_id, new.id) ON CONFLICT DO NOTHING;
END;
CREATE TRIGGER taste_dirty_rating_insert AFTER INSERT ON taste_choices BEGIN
    INSERT INTO taste_dirty SELECT account_id,new.media_id FROM taste_ratings WHERE id=new.rating_id ON CONFLICT DO NOTHING;
END;
