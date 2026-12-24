-- A person kept the same across runs: their appearance in words and up to three pictures.
CREATE TABLE characters (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    name TEXT NOT NULL COLLATE NOCASE,
    appearance TEXT NOT NULL,
    face INTEGER REFERENCES media(id) ON DELETE SET NULL,
    body INTEGER REFERENCES media(id) ON DELETE SET NULL,
    scene INTEGER REFERENCES media(id) ON DELETE SET NULL,
    UNIQUE(account_id, name)
);
-- Deleting an item finds the characters it pictures without reading them all.
CREATE INDEX characters_face ON characters(face) WHERE face IS NOT NULL;
CREATE INDEX characters_body ON characters(body) WHERE body IS NOT NULL;
CREATE INDEX characters_scene ON characters(scene) WHERE scene IS NOT NULL;
