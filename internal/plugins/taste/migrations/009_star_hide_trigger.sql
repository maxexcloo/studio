-- The store's Star and Hide migration dropped this trigger to replace media.verdict.
DROP TRIGGER IF EXISTS taste_dirty_media_update;
CREATE TRIGGER taste_dirty_media_update AFTER UPDATE OF prompt,title,path,verdict,deleted_at,caption,tags ON media
WHEN new.deleted_at IS NULL BEGIN
    INSERT OR IGNORE INTO taste_dirty VALUES (new.account_id, new.id);
END;
INSERT OR IGNORE INTO taste_dirty SELECT account_id, id FROM media WHERE verdict <> 'neutral' AND deleted_at IS NULL;
