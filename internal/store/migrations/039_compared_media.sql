-- A comparison includes an item itself or the job that made it. The Compare plugin replaces this
-- empty view with its own once enabled.
DROP VIEW compared_media;
CREATE VIEW compared_media(media_id, job_id) AS SELECT NULL, NULL WHERE 0;
