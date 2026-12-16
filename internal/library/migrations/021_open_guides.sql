-- Guides serve every account, and a binding whose guide is gone binds nothing.
UPDATE library_items SET uncensored=0 WHERE owner_id=0 AND kind IN ('guides','guide-bindings');
DELETE FROM library_items WHERE owner_id=0 AND kind='guide-bindings' AND NOT EXISTS (
	SELECT 1 FROM library_items g WHERE g.owner_id=0 AND g.kind='guides' AND g.id=library_items.guide);
