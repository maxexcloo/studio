-- When a decided card was undone back to ready, so it returns to the top of the deck across reloads.
ALTER TABLE dream_cards ADD COLUMN undone_at INTEGER;
CREATE INDEX dream_cards_undone ON dream_cards(account_id, undone_at DESC) WHERE status = 'ready' AND undone_at IS NOT NULL;
