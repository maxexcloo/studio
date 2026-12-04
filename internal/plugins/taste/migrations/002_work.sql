CREATE TABLE taste_dirty (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    media_id INTEGER NOT NULL,
    PRIMARY KEY (account_id, media_id)
);
CREATE TABLE taste_work (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    text TEXT NOT NULL,
    path TEXT NOT NULL,
    due INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (account_id, key)
);
CREATE INDEX taste_work_due ON taste_work(due, account_id);

CREATE TRIGGER taste_dirty_media_insert AFTER INSERT ON media BEGIN
    INSERT OR IGNORE INTO taste_dirty VALUES (new.account_id, new.id);
END;
CREATE TRIGGER taste_dirty_media_update AFTER UPDATE OF prompt,title,path,verdict,deleted_at ON media
WHEN new.deleted_at IS NULL BEGIN
    INSERT OR IGNORE INTO taste_dirty VALUES (new.account_id, new.id);
END;
CREATE TRIGGER taste_dirty_history_insert AFTER INSERT ON legacy_import_records
WHEN new.kind='taste' AND new.account_id IS NOT NULL BEGIN
    INSERT OR IGNORE INTO taste_dirty VALUES (new.account_id, 0);
END;
CREATE TRIGGER taste_dirty_history_update AFTER UPDATE ON legacy_import_records
WHEN new.kind='taste' AND new.account_id IS NOT NULL BEGIN
    INSERT OR IGNORE INTO taste_dirty VALUES (new.account_id, 0);
END;

INSERT INTO taste_dirty SELECT account_id,id FROM media WHERE deleted_at IS NULL;
INSERT OR IGNORE INTO taste_dirty SELECT account_id,0 FROM legacy_import_records WHERE kind='taste' AND account_id IS NOT NULL;

CREATE TRIGGER taste_dirty_rating_insert AFTER INSERT ON taste_choices BEGIN
    INSERT OR IGNORE INTO taste_dirty SELECT account_id,new.media_id FROM taste_ratings WHERE id=new.rating_id;
END;
