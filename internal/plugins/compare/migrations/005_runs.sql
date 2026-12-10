-- A comparison asked for its variants' results, which make one run.
UPDATE jobs SET origin = 'compare', origin_ref = CAST(v.comparison_id AS TEXT)
FROM comparison_variants v WHERE v.job_id = jobs.id;
UPDATE media SET origin = 'compare', origin_ref = CAST(v.comparison_id AS TEXT)
FROM comparison_variants v WHERE v.job_id = media.job_id;
