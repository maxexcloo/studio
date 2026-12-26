-- Cover the gallery's facet columns (duration, parent_id, job_id) so /api/gallery/filters
-- scans media_listed without touching media table rows.
DROP INDEX media_listed;
CREATE INDEX media_listed ON media (account_id, kind, created_at, id, origin, verdict, review, viewed_at, model, width, height, hidden, deleted_at, set_id, duration, parent_id, job_id) WHERE hidden = 0 AND (deleted_at IS NOT NULL) = 0;
