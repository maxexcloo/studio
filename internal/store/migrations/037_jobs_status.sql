-- Jobs are never pruned, so the queue and background work find unfinished ones by status.
CREATE INDEX jobs_status ON jobs(status, account_id);
