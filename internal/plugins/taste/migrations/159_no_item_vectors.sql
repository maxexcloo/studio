-- Prompt Ideas ranks its examples by their weights, so Taste embeds no items. The vectors kept are
-- phrases' own, which can't be told from items' and are made again as tidy-ups next need them.
DROP TRIGGER taste_dirty_media_insert;
DROP TRIGGER taste_dirty_rating_insert;
DROP TRIGGER taste_dirty_media_update;
DROP TABLE taste_dirty;
DROP TABLE taste_work;
DELETE FROM taste_vectors;
