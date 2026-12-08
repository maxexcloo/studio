-- Deleting an item looks up the comparisons that reference it.
CREATE INDEX comparisons_source ON comparisons(source_id);
CREATE INDEX comparisons_winner ON comparisons(winner_id);
