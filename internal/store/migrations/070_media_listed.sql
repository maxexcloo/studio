-- The gallery lists only what is neither hidden, such as Dream's passes, nor deleted. The trailing
-- columns cover its counts and timeline.
CREATE INDEX media_listed ON media (account_id, kind, created_at, id, origin, verdict, review, viewed_at) WHERE hidden = 0 AND (deleted_at IS NOT NULL) = 0;
