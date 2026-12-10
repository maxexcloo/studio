-- A comparison owns the set its variants' results join, which Studio's migration named by its ID.
ALTER TABLE comparisons ADD COLUMN set_id INTEGER REFERENCES sets(id) ON DELETE SET NULL;
CREATE INDEX comparisons_set ON comparisons(set_id) WHERE set_id IS NOT NULL;
UPDATE comparisons SET set_id = s.id FROM sets s
WHERE s.account_id = comparisons.account_id AND s.origin = 'compare' AND s.origin_ref = CAST(comparisons.id AS TEXT)
    AND s.origin_ref <> ''; -- lets the lookup use sets_named
UPDATE sets SET origin_ref = '' WHERE origin = 'compare';
