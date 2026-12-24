-- The version an administrator reviewed: one saved since without review is Changed.
ALTER TABLE library_items ADD COLUMN reviewed_version INTEGER;
UPDATE library_items SET reviewed_version = version WHERE reviewed_at IS NOT NULL;
