-- The wording each built-in template was last seeded with (seedStyles), so a record nobody edited
-- follows a newer built-in. The previous app's copies of templates go, except the uncensored-only
-- ones, which have no built-in.
CREATE TABLE library_style_seeds (id TEXT PRIMARY KEY, entry TEXT NOT NULL CHECK(json_valid(entry)));
DELETE FROM library_item_versions WHERE owner_id=0 AND kind='styles' AND id LIKE 'legacy:%'
	AND id NOT IN (SELECT id FROM library_items WHERE owner_id=0 AND kind='styles' AND uncensored=1);
DELETE FROM library_items WHERE owner_id=0 AND kind='styles' AND id LIKE 'legacy:%' AND uncensored=0;
