-- A model's Uncensored flag is its Library record's, which restricted_models mirrors for Studio's
-- core. Settings › Admin › Models wrote only the table, so each side takes what the other held.
INSERT OR IGNORE INTO restricted_models
SELECT id FROM library_items WHERE owner_id=0 AND kind='models' AND uncensored=1;
UPDATE library_items SET uncensored=1
WHERE owner_id=0 AND kind='models' AND uncensored=0 AND id IN (SELECT model FROM restricted_models);
