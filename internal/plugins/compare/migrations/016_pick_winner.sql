-- The result picked as a comparison's winner, which Dream learns from as from its own comparisons.
ALTER TABLE comparisons ADD COLUMN winner_id INTEGER REFERENCES media(id) ON DELETE SET NULL;
ALTER TABLE comparisons ADD COLUMN picked_at INTEGER;
CREATE INDEX comparisons_winner ON comparisons(winner_id) WHERE winner_id IS NOT NULL;
