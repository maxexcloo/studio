-- A character's other reference pictures: a three-quarter view and a sheet of expressions.
ALTER TABLE characters ADD COLUMN angle INTEGER REFERENCES media(id) ON DELETE SET NULL;
ALTER TABLE characters ADD COLUMN expressions INTEGER REFERENCES media(id) ON DELETE SET NULL;
CREATE INDEX characters_angle ON characters(angle) WHERE angle IS NOT NULL;
CREATE INDEX characters_expressions ON characters(expressions) WHERE expressions IS NOT NULL;
