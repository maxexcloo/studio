-- The job that made an item, so reading its run needs no scan of every job's results.
ALTER TABLE media ADD COLUMN job_id INTEGER REFERENCES jobs(id) ON DELETE SET NULL;
UPDATE media SET job_id = made.job FROM (SELECT r.value AS media_id, j.account_id, max(j.id) AS job
    FROM jobs j, json_each(j.result_ids) r GROUP BY r.value, j.account_id) made
WHERE media.id = made.media_id AND media.account_id = made.account_id;
CREATE INDEX media_job ON media(job_id);
