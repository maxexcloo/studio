-- Whether an item has a vector, kept by triggers, so finding items to embed reads an index
-- rather than every item.
ALTER TABLE media ADD COLUMN embedded INTEGER NOT NULL DEFAULT 0 CHECK (embedded IN (0, 1));
UPDATE media SET embedded = 1 WHERE id IN (SELECT media_id FROM media_vectors);
CREATE INDEX media_unembedded ON media(id) WHERE embedded = 0 AND deleted_at IS NULL AND (hidden = 0 OR set_id <> '');
CREATE TRIGGER media_vectors_insert AFTER INSERT ON media_vectors BEGIN
    UPDATE media SET embedded = 1 WHERE id = new.media_id;
END;
CREATE TRIGGER media_vectors_delete AFTER DELETE ON media_vectors BEGIN
    UPDATE media SET embedded = 0 WHERE id = old.media_id;
END;
-- A vector changes nothing the gallery shows, so it leaves the media revision alone.
DROP TRIGGER media_revision_update;
CREATE TRIGGER media_revision_update AFTER UPDATE ON media WHEN old.embedded = new.embedded BEGIN
    INSERT INTO media_revisions VALUES (old.account_id, 1), (new.account_id, 1) ON CONFLICT DO UPDATE SET revision = revision + 1;
END;
