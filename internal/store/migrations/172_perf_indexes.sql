-- A thread's jobs, newest first.
CREATE INDEX IF NOT EXISTS jobs_origin_ref ON jobs(account_id, origin, origin_ref, id DESC) WHERE origin_ref <> '' AND archived_at IS NULL;
-- Failed jobs waiting for their next try.
CREATE INDEX IF NOT EXISTS jobs_retrying ON jobs(retry_at) WHERE status = 'failed' AND retry_at > 0 AND archived_at IS NULL;
-- When a kind of request last succeeded.
CREATE INDEX IF NOT EXISTS model_samples_kind ON model_samples(kind, succeeded, created_at DESC);
-- An account's vectors in the order of their items.
CREATE INDEX IF NOT EXISTS media_vectors_account_media ON media_vectors(account_id, media_id);
