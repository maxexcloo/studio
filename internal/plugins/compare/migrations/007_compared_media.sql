DROP VIEW compared_media;
CREATE VIEW compared_media(media_id, job_id) AS SELECT media_id, job_id FROM comparison_variants;
CREATE INDEX comparison_variants_media ON comparison_variants(media_id);
CREATE INDEX comparison_variants_job ON comparison_variants(job_id);
