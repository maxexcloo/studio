-- The gallery lists only what is neither hidden, such as Dream's passes, nor deleted. The trailing
-- columns cover its counts, timeline and facets.
CREATE INDEX media_listed ON media (account_id, kind, created_at, id, origin, verdict, review, viewed_at, model, width, height) WHERE hidden = 0 AND (deleted_at IS NOT NULL) = 0;
