-- The gallery describer's captions and tags feed Taste's embeddings, so a new one refreshes them.
DROP TRIGGER taste_dirty_media_update;
CREATE TRIGGER taste_dirty_media_update AFTER UPDATE OF prompt,title,path,verdict,deleted_at,caption,tags ON media
WHEN new.deleted_at IS NULL BEGIN
    INSERT OR IGNORE INTO taste_dirty VALUES (new.account_id, new.id);
END;
-- Captions now come from media, so Taste's own caption vectors are stale.
DELETE FROM taste_work;
DELETE FROM taste_vectors;
INSERT OR IGNORE INTO taste_dirty SELECT account_id,id FROM media WHERE deleted_at IS NULL;
INSERT OR IGNORE INTO taste_dirty SELECT account_id,0 FROM legacy_import_records WHERE kind='taste' AND account_id IS NOT NULL;
