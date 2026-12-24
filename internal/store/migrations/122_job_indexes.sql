-- When anyone's own work last changed, read without walking Dream's jobs.
CREATE INDEX jobs_own_updated ON jobs(updated_at) WHERE origin<>'dream';
-- Nothing reads trashed media since 067_no_trash.
DROP INDEX media_trash;
