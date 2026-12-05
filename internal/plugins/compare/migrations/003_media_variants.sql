-- A variant may be existing media instead of a job.
ALTER TABLE comparison_variants ADD COLUMN media_id INTEGER REFERENCES media(id) ON DELETE SET NULL;

-- Replaces core's empty view, so the gallery marks and filters compared media.
DROP VIEW compared_media;
CREATE VIEW compared_media(media_id) AS
    SELECT r.value FROM comparison_variants v JOIN jobs j ON j.id = v.job_id, json_each(j.result_ids) r
    UNION ALL
    SELECT media_id FROM comparison_variants WHERE media_id IS NOT NULL;
