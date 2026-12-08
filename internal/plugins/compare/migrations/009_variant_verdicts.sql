-- A comparison's rating becomes the verdict on its variants' media: a like goes to its winner, or to
-- every variant without one, and a dislike to every variant. Media that already has a verdict keeps it.
CREATE TEMP TABLE rated(media_id INTEGER PRIMARY KEY, verdict TEXT NOT NULL);
INSERT OR IGNORE INTO rated
SELECT m.id, c.rating
FROM comparisons c JOIN comparison_variants v ON v.comparison_id = c.id LEFT JOIN jobs j ON j.id = v.job_id,
     json_each(iif(j.id IS NULL, json_array(v.media_id), (SELECT json_group_array(r.id) FROM media r WHERE r.job_id = j.id))) ids
JOIN media m ON m.id = ids.value
WHERE c.rating = 'dislike' AND m.account_id = c.account_id AND m.verdict = 'neutral' AND m.deleted_at IS NULL AND NOT m.hidden;
INSERT OR IGNORE INTO rated
SELECT m.id, c.rating
FROM comparisons c JOIN comparison_variants v ON v.comparison_id = c.id LEFT JOIN jobs j ON j.id = v.job_id,
     json_each(iif(j.id IS NULL, json_array(v.media_id), (SELECT json_group_array(r.id) FROM media r WHERE r.job_id = j.id))) ids
JOIN media m ON m.id = ids.value
WHERE c.rating = 'like' AND (c.winner_id IS NULL OR c.winner_id = m.id)
  AND m.account_id = c.account_id AND m.verdict = 'neutral' AND m.deleted_at IS NULL AND NOT m.hidden;
INSERT INTO media_verdicts(media_id, previous, created_at) SELECT media_id, 'neutral', unixepoch('now') * 1000 FROM rated;
UPDATE media SET verdict = (SELECT verdict FROM rated WHERE media_id = media.id) WHERE id IN (SELECT media_id FROM rated);
DROP TABLE rated;

ALTER TABLE comparisons DROP COLUMN rating;
-- A winner's like teaches Taste as any other, so the winner no longer keeps a rating of its own.
ALTER TABLE comparisons DROP COLUMN taste_rating_id;
