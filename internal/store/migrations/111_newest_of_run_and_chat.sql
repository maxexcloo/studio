-- Counting runs and chats asks, for each listed item, whether its run or chat holds a newer one.
-- These hold all that asks, so it is answered from the index: before, each item read its own row
-- for its run and then a newer member's row, and an item in a chat read every row before its own.
DROP INDEX media_set;
CREATE INDEX media_set ON media (set_id, created_at, id, kind, hidden, deleted_at, verdict, review) WHERE set_id IS NOT NULL;
DROP INDEX media_origin_ref;
CREATE INDEX media_origin_ref ON media (account_id, origin_ref, created_at, id, kind, origin, hidden, deleted_at, verdict, review) WHERE origin_ref <> '';
DROP INDEX media_listed;
CREATE INDEX media_listed ON media (account_id, kind, created_at, id, origin, verdict, review, viewed_at, model, width, height, hidden, deleted_at, set_id) WHERE hidden = 0 AND (deleted_at IS NOT NULL) = 0;
