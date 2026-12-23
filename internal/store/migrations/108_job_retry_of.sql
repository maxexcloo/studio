-- A job run again names the job it first was, so what follows that job follows its retries.
ALTER TABLE jobs ADD COLUMN retry_of INTEGER;
CREATE INDEX jobs_retry_of ON jobs(retry_of) WHERE retry_of IS NOT NULL;
