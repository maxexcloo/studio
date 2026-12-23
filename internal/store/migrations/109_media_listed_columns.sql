-- The planner counts an index as covering only when it holds every column a query names, even
-- those its own WHERE settles. Without hidden and deleted_at it read the whole table for every
-- count, timeline and facet instead.
DROP INDEX media_listed;
CREATE INDEX media_listed ON media (account_id, kind, created_at, id, origin, verdict, review, viewed_at, model, width, height, hidden, deleted_at) WHERE hidden = 0 AND (deleted_at IS NOT NULL) = 0;
