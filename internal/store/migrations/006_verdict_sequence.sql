ALTER TABLE media_verdicts RENAME TO old_media_verdicts;
CREATE TABLE media_verdicts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    previous TEXT NOT NULL,
    created_at INTEGER NOT NULL DEFAULT 0
);
INSERT INTO media_verdicts(id,media_id,previous) SELECT id,media_id,previous FROM old_media_verdicts;
DROP TABLE old_media_verdicts;
CREATE INDEX media_verdicts_item ON media_verdicts(media_id,id DESC);
ALTER TABLE media ADD COLUMN legacy_item_id TEXT;
CREATE INDEX media_legacy_item ON media(account_id, legacy_item_id) WHERE legacy_item_id IS NOT NULL;
