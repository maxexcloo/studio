-- Deleting an item or a card looks up the cards that reference it.
CREATE INDEX dream_cards_source ON dream_cards(source_id);
CREATE INDEX dream_cards_parent ON dream_cards(parent_card);
