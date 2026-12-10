-- A card owns the staged set its results join, which Studio's migration named by its ID.
ALTER TABLE dream_cards ADD COLUMN set_id INTEGER REFERENCES sets(id) ON DELETE SET NULL;
CREATE INDEX dream_cards_set ON dream_cards(set_id) WHERE set_id IS NOT NULL;
UPDATE dream_cards SET set_id = s.id FROM sets s
WHERE s.account_id = dream_cards.account_id AND s.origin = 'dream' AND s.origin_ref = CAST(dream_cards.id AS TEXT)
    AND s.origin_ref <> ''; -- lets the lookup use sets_named
UPDATE sets SET origin_ref = '' WHERE origin = 'dream';
