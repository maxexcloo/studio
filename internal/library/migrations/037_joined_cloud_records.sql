-- 036 also made a record for each joined pair of models a comparison's media holds, which names
-- no model. Those records, still named by their ID, go.
DELETE FROM library_items WHERE owner_id=0 AND kind='models' AND id LIKE 'grok-imagine-%' AND id LIKE '%, %' AND name=id;
