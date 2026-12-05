-- Recreate and More jobs were marked linked, so they could never be retried. Only Dream jobs
-- (and comparison jobs, which the Compare plugin marks again) are linked.
UPDATE jobs SET linked = 0 WHERE linked = 1 AND staged_set NOT LIKE 'dream:%';
