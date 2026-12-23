DROP VIEW compared_media;
CREATE VIEW compared_media(media_id, job_id, comparison_id, archived) AS
	SELECT v.media_id, v.job_id, v.comparison_id, c.archived_at IS NOT NULL
	FROM comparison_variants v JOIN comparisons c ON c.id = v.comparison_id;
