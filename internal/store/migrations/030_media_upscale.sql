-- The hidden upscaled copy an upscale job made of an image, which goes to and from the trash
-- with it.
ALTER TABLE media ADD COLUMN upscale_id INTEGER REFERENCES media(id) ON DELETE SET NULL;
CREATE TRIGGER media_upscale_trash AFTER UPDATE OF deleted_at ON media WHEN new.upscale_id IS NOT NULL BEGIN
    UPDATE media SET deleted_at = new.deleted_at WHERE id = new.upscale_id;
END;
