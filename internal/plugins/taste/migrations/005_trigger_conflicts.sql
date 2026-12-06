-- An UPSERT's conflict policy overrides OR IGNORE inside the triggers it fires, such as the legacy
-- sync's media upsert, so marking work uses ON CONFLICT DO NOTHING.
DROP TRIGGER taste_dirty_media_insert;
CREATE TRIGGER taste_dirty_media_insert AFTER INSERT ON media BEGIN
    INSERT INTO taste_dirty VALUES (new.account_id, new.id) ON CONFLICT DO NOTHING;
END;
DROP TRIGGER taste_dirty_media_update;
CREATE TRIGGER taste_dirty_media_update AFTER UPDATE OF prompt,title,path,verdict,deleted_at,caption,tags ON media
WHEN new.deleted_at IS NULL BEGIN
    INSERT INTO taste_dirty VALUES (new.account_id, new.id) ON CONFLICT DO NOTHING;
END;
DROP TRIGGER taste_dirty_history_insert;
CREATE TRIGGER taste_dirty_history_insert AFTER INSERT ON legacy_import_records
WHEN new.kind='taste' AND new.account_id IS NOT NULL BEGIN
    INSERT INTO taste_dirty VALUES (new.account_id, 0) ON CONFLICT DO NOTHING;
END;
DROP TRIGGER taste_dirty_history_update;
CREATE TRIGGER taste_dirty_history_update AFTER UPDATE ON legacy_import_records
WHEN new.kind='taste' AND new.account_id IS NOT NULL BEGIN
    INSERT INTO taste_dirty VALUES (new.account_id, 0) ON CONFLICT DO NOTHING;
END;
DROP TRIGGER taste_dirty_rating_insert;
CREATE TRIGGER taste_dirty_rating_insert AFTER INSERT ON taste_choices BEGIN
    INSERT INTO taste_dirty SELECT account_id,new.media_id FROM taste_ratings WHERE id=new.rating_id ON CONFLICT DO NOTHING;
END;
