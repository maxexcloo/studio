-- Open jobs, recent usage scans, and per-model timing history.
CREATE INDEX IF NOT EXISTS jobs_open ON jobs(account_id, status) WHERE status IN ('queued', 'running', 'cancelling');
CREATE INDEX IF NOT EXISTS jobs_created ON jobs(created_at);
CREATE INDEX IF NOT EXISTS jobs_timings ON jobs(account_id, kind, provider, model, created_at DESC) WHERE status = 'done';
