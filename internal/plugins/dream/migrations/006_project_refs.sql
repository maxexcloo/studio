-- Dream results name the project their card followed.
UPDATE jobs SET origin_ref = CAST(c.project_id AS TEXT)
FROM dream_jobs d JOIN dream_cards c ON c.id = d.card_id WHERE d.job_id = jobs.id AND c.project_id IS NOT NULL;
UPDATE media SET origin_ref = CAST(c.project_id AS TEXT)
FROM dream_cards c WHERE media.set_id = 'dream:' || c.id AND c.project_id IS NOT NULL;
