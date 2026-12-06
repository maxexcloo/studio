-- A comparison asked for its variants' results, which make one run.
UPDATE jobs SET origin = 'compare', origin_ref = CAST(v.comparison_id AS TEXT), result_set = 'compare:' || v.comparison_id
FROM comparison_variants v WHERE v.job_id = jobs.id;
UPDATE media SET origin = 'compare', origin_ref = CAST(v.comparison_id AS TEXT), set_id = 'compare:' || v.comparison_id
FROM comparison_variants v JOIN jobs j ON j.id = v.job_id, json_each(j.result_ids) r WHERE r.value = media.id;
