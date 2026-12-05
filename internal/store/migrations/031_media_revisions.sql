-- Each account's media revision moves with every change to its media, so summaries computed from
-- them can be kept until it does.
CREATE TABLE media_revisions (
    account_id INTEGER PRIMARY KEY,
    revision INTEGER NOT NULL
);
CREATE TRIGGER media_revision_insert AFTER INSERT ON media BEGIN
    INSERT INTO media_revisions VALUES (new.account_id, 1) ON CONFLICT DO UPDATE SET revision = revision + 1;
END;
CREATE TRIGGER media_revision_update AFTER UPDATE ON media BEGIN
    INSERT INTO media_revisions VALUES (old.account_id, 1), (new.account_id, 1) ON CONFLICT DO UPDATE SET revision = revision + 1;
END;
CREATE TRIGGER media_revision_delete AFTER DELETE ON media BEGIN
    INSERT INTO media_revisions VALUES (old.account_id, 1) ON CONFLICT DO UPDATE SET revision = revision + 1;
END;
