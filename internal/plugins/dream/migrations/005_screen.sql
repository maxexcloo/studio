-- Who decided a card: you, or Dream when its screen passed a comparison as too similar.
ALTER TABLE dream_cards ADD COLUMN decided_by TEXT NOT NULL DEFAULT 'you';
