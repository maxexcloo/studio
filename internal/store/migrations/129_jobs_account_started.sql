DROP INDEX IF EXISTS jobs_account_started;
CREATE INDEX IF NOT EXISTS jobs_account_started ON jobs(account_id, started_at) WHERE started_at IS NOT NULL;
