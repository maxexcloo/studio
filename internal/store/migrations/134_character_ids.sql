-- A deleted character's ID is never given to a new one, so a Dream project that names it finds no one.
CREATE TABLE characters_kept (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    name TEXT NOT NULL COLLATE NOCASE,
    appearance TEXT NOT NULL,
    face INTEGER REFERENCES media(id) ON DELETE SET NULL,
    body INTEGER REFERENCES media(id) ON DELETE SET NULL,
    scene INTEGER REFERENCES media(id) ON DELETE SET NULL,
    angle INTEGER REFERENCES media(id) ON DELETE SET NULL,
    expressions INTEGER REFERENCES media(id) ON DELETE SET NULL,
    turnaround INTEGER REFERENCES media(id) ON DELETE SET NULL,
    UNIQUE(account_id, name)
);
INSERT INTO characters_kept(id,account_id,name,appearance,face,body,scene,angle,expressions,turnaround)
SELECT id,account_id,name,appearance,face,body,scene,angle,expressions,turnaround FROM characters;
DROP TABLE characters;
ALTER TABLE characters_kept RENAME TO characters;
CREATE INDEX characters_face ON characters(face) WHERE face IS NOT NULL;
CREATE INDEX characters_body ON characters(body) WHERE body IS NOT NULL;
CREATE INDEX characters_scene ON characters(scene) WHERE scene IS NOT NULL;
CREATE INDEX characters_angle ON characters(angle) WHERE angle IS NOT NULL;
CREATE INDEX characters_expressions ON characters(expressions) WHERE expressions IS NOT NULL;
CREATE INDEX characters_turnaround ON characters(turnaround) WHERE turnaround IS NOT NULL;
