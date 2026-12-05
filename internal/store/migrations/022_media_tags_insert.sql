-- Media can arrive with tags, such as a legacy caption's.
CREATE TRIGGER media_tags_insert AFTER INSERT ON media BEGIN
    INSERT OR IGNORE INTO media_tags SELECT new.id, new.account_id, value FROM json_each(new.tags) WHERE type = 'text';
END;
