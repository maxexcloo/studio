-- Whether a bulk run made the job, and so its images, small, as Images Bulk Draft asked at the time.
ALTER TABLE jobs ADD COLUMN draft INTEGER NOT NULL DEFAULT 0 CHECK (draft IN (0, 1));
ALTER TABLE media ADD COLUMN draft INTEGER NOT NULL DEFAULT 0 CHECK (draft IN (0, 1));

-- Until now a like worked it out from the account's setting and the size of the run.
UPDATE jobs SET draft = 1 FROM (
    SELECT j.account_id, coalesce(j.group_id, j.id) AS run, p.value->>'$.draftBulkMin' AS least,
        sum(coalesce(j.request->>'$.n', 1)) AS images
    FROM jobs j JOIN account_preferences p ON p.account_id = j.account_id
    WHERE j.kind = 'image' AND p.value->>'$.draftBulkMin' > 0
    GROUP BY 1, 2
) bulk
WHERE jobs.kind = 'image' AND jobs.account_id = bulk.account_id AND coalesce(jobs.group_id, jobs.id) = bulk.run
    AND bulk.images >= bulk.least;
UPDATE media SET draft = 1 WHERE kind = 'image' AND job_id IN (SELECT id FROM jobs WHERE draft);
