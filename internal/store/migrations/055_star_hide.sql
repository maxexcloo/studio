-- Likes and favourites become stars, dislikes become hidden items; a hide outranks a star.
DROP TRIGGER IF EXISTS taste_dirty_media_update;
DROP INDEX media_favourites;
ALTER TABLE media RENAME COLUMN verdict TO old_verdict;
ALTER TABLE media ADD COLUMN verdict TEXT NOT NULL DEFAULT 'neutral' CHECK (verdict IN ('star','hide','neutral'));
UPDATE media SET verdict = CASE WHEN old_verdict = 'dislike' THEN 'hide' WHEN old_verdict = 'like' OR favourite = 1 THEN 'star' ELSE 'neutral' END;
ALTER TABLE media DROP COLUMN old_verdict;
ALTER TABLE media DROP COLUMN favourite;
UPDATE media_verdicts SET previous = CASE previous WHEN 'like' THEN 'star' WHEN 'dislike' THEN 'hide' ELSE previous END;
UPDATE gallery_views SET filters = json_remove(CASE
    WHEN filters->>'$.verdict' = 'dislike' THEN json_set(filters, '$.verdict', 'hide')
    WHEN filters->>'$.verdict' = 'like' OR filters->>'$.favourite' = 1 THEN json_set(filters, '$.verdict', 'star')
    ELSE filters END, '$.favourite', '$.excludeDisliked');
