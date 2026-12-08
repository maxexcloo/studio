-- A job's results are the media that name it in media.job_id.
UPDATE media SET job_id = made.job FROM (SELECT r.value AS media_id, j.account_id, max(j.id) AS job
    FROM jobs j, json_each(j.result_ids) r GROUP BY r.value, j.account_id) made
WHERE media.job_id IS NULL AND media.id = made.media_id AND media.account_id = made.account_id;
ALTER TABLE jobs DROP COLUMN result_ids;
