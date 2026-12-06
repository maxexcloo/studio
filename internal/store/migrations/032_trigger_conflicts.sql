-- An UPSERT's conflict policy overrides OR IGNORE inside the triggers it fires, so these use
-- ON CONFLICT DO NOTHING, which holds under any outer statement.
DROP TRIGGER media_tags_insert;
CREATE TRIGGER media_tags_insert AFTER INSERT ON media BEGIN
    INSERT INTO media_tags SELECT new.id, new.account_id, value FROM json_each(new.tags) WHERE type = 'text' ON CONFLICT DO NOTHING;
END;
DROP TRIGGER media_tags_update;
CREATE TRIGGER media_tags_update AFTER UPDATE OF tags, account_id ON media BEGIN
    DELETE FROM media_tags WHERE media_id = new.id;
    INSERT INTO media_tags SELECT new.id, new.account_id, value FROM json_each(new.tags) WHERE type = 'text' ON CONFLICT DO NOTHING;
END;
DROP TRIGGER media_loras_insert;
CREATE TRIGGER media_loras_insert AFTER INSERT ON media BEGIN
    INSERT INTO media_loras SELECT media_id, account_id, name FROM media_lora_names WHERE media_id = new.id ON CONFLICT DO NOTHING;
END;
DROP TRIGGER media_loras_update;
CREATE TRIGGER media_loras_update AFTER UPDATE OF params, account_id ON media BEGIN
    DELETE FROM media_loras WHERE media_id = new.id;
    INSERT INTO media_loras SELECT media_id, account_id, name FROM media_lora_names WHERE media_id = new.id ON CONFLICT DO NOTHING;
END;
