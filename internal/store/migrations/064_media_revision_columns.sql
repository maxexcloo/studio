-- The revision keeps gallery facets, so it moves only with the columns they count or filter on;
-- marks such as viewed and review, and background writes such as thumbnails, leave it alone.
DROP TRIGGER media_revision_update;
CREATE TRIGGER media_revision_update AFTER UPDATE OF account_id, created_at, deleted_at, duration, height, hidden, kind, model,
    origin, origin_ref, parent_id, set_id, tags, verdict, width ON media BEGIN
    INSERT INTO media_revisions VALUES (old.account_id, 1), (new.account_id, 1) ON CONFLICT DO UPDATE SET revision = revision + 1;
END;
