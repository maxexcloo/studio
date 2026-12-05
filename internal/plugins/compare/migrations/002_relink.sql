-- Core migration 016 unlinks jobs that aren't Dream's; comparison jobs stay linked.
UPDATE jobs SET linked = 1 WHERE id IN (SELECT job_id FROM comparison_variants WHERE job_id IS NOT NULL);
