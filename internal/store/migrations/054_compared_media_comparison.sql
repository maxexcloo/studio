-- The Compare plugin replaces this empty view with its own once enabled.
DROP VIEW compared_media;
CREATE VIEW compared_media(media_id, job_id, comparison_id) AS SELECT NULL, NULL, NULL WHERE 0;
