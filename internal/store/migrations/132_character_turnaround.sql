-- A character's turnaround sheet: front, side and back in one picture.
ALTER TABLE characters ADD COLUMN turnaround INTEGER REFERENCES media(id) ON DELETE SET NULL;
CREATE INDEX characters_turnaround ON characters(turnaround) WHERE turnaround IS NOT NULL;
