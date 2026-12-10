-- Quota resets name their day as an epoch day, as usage statistics do, and a job's request is kept on the job.
CREATE TABLE dream_quota_resets_new (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    day INTEGER NOT NULL,
    kind TEXT NOT NULL,
    last_job_id INTEGER NOT NULL,
    PRIMARY KEY(account_id,day,kind)
);
INSERT INTO dream_quota_resets_new SELECT account_id, unixepoch(day) / 86400, kind, last_job_id FROM dream_quota_resets;
DROP TABLE dream_quota_resets;
ALTER TABLE dream_quota_resets_new RENAME TO dream_quota_resets;
ALTER TABLE dream_jobs DROP COLUMN request;
