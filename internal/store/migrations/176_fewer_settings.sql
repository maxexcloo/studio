-- Bulk drafts go, with the upgrades of those liked. An upgrade still waiting is stopped, and the rest become what
-- their results already were, the composer's, kept out of every list as they always were.
UPDATE jobs SET status = 'cancelled' WHERE origin = 'dream' AND origin_ref = 'draft' AND status = 'queued';
UPDATE jobs SET origin = 'composer', origin_ref = '',
    archived_at = CASE WHEN status IN ('done', 'failed', 'cancelled') THEN coalesce(archived_at, updated_at) ELSE archived_at END
    WHERE origin = 'dream' AND origin_ref = 'draft';
ALTER TABLE jobs DROP COLUMN draft;
ALTER TABLE media DROP COLUMN draft;

-- The settings for them go too, with Compact Days, now always on, and Differences, which follow Captions.
UPDATE account_preferences SET value = json_remove(value, '$.draftBulkImages', '$.draftBulkMin', '$.compactDays', '$.tileDifferences')
    WHERE value->>'$.draftBulkImages' IS NOT NULL OR value->>'$.draftBulkMin' IS NOT NULL OR value->>'$.compactDays' IS NOT NULL
        OR value->>'$.tileDifferences' IS NOT NULL;
