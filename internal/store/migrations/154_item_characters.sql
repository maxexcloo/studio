-- Who a job shows, set as they join its request, kept with the job and then its results. Deleting a
-- character leaves its items as they are, naming it no longer.
ALTER TABLE jobs ADD COLUMN characters TEXT NOT NULL DEFAULT '[]';
CREATE TABLE media_characters (
    media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    PRIMARY KEY (media_id, character_id)
) WITHOUT ROWID;
CREATE INDEX media_characters_character ON media_characters(character_id, media_id);

-- A character's own pictures show it too, for as long as they are its pictures.
CREATE VIEW shown_characters(media_id, character_id) AS
    SELECT media_id, character_id FROM media_characters
    UNION ALL
    SELECT p.value, c.id FROM characters c, json_each(json_array(c.face, c.body, c.scene, c.angle, c.expressions, c.turnaround)) p
    WHERE p.value IS NOT NULL;
