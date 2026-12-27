-- The people Dream's taste ideas draw from become saved characters, so each is kept once: a sketch
-- one already describes joins them, and the rest are saved without pictures. A profile keeps their
-- IDs as "characters" in place of its "cast" of sketches.
CREATE TABLE taste_cast_moved (
    account_id INTEGER NOT NULL,
    place INTEGER NOT NULL,
    sketch TEXT NOT NULL,
    -- A few words of the sketch, and one no other character can have until it takes them.
    name TEXT,
    held TEXT NOT NULL DEFAULT (lower(hex(randomblob(8)))),
    character_id INTEGER
);
INSERT INTO taste_cast_moved(account_id, place, sketch)
SELECT p.account_id, e.key, trim(e.value) FROM taste_profiles p, json_each(p.value, '$.cast') e WHERE trim(e.value) <> '';

-- Add to Taste Cast kept an appearance on one line, cut to 200 characters.
UPDATE taste_cast_moved SET character_id = (
    SELECT min(c.id) FROM (
        SELECT id, account_id, trim(replace(replace(replace(replace(replace(replace(appearance,
            char(13), ' '), char(10), ' '), char(9), ' '), ' ', ' ' || char(1)), char(1) || ' ', ''), char(1), '')) AS line
        FROM characters
    ) c WHERE c.account_id = taste_cast_moved.account_id AND (c.line = sketch COLLATE NOCASE
        OR length(c.line) > 200 AND length(sketch) > 100 AND substr(c.line, 1, length(sketch)) = sketch COLLATE NOCASE)
);

-- Without its article, cut to 40 characters at the end of a word, with a capital.
UPDATE taste_cast_moved SET name = CASE
    WHEN sketch LIKE 'a _%' THEN substr(sketch, 3) WHEN sketch LIKE 'an _%' THEN substr(sketch, 4) ELSE sketch END;
UPDATE taste_cast_moved SET name = CASE WHEN substr(name, 41, 1) <> ' ' AND instr(substr(name, 1, 40), ' ') > 0
    THEN rtrim(substr(name, 1, 40), replace(substr(name, 1, 40), ' ', '')) ELSE substr(name, 1, 40) END
WHERE length(name) > 40;
UPDATE taste_cast_moved SET name = rtrim(name, ' ,;:-');
UPDATE taste_cast_moved SET name = upper(substr(name, 1, 1)) || substr(name, 2);

INSERT INTO characters(account_id, name, appearance)
SELECT account_id, held, sketch FROM taste_cast_moved WHERE character_id IS NULL ORDER BY account_id, place;
UPDATE taste_cast_moved SET character_id = (
    SELECT c.id FROM characters c WHERE c.account_id = taste_cast_moved.account_id AND c.name = held)
WHERE character_id IS NULL;
-- A name already taken gains the sketch's number, then, if that is taken too, what it was held under.
UPDATE OR IGNORE characters SET name = (SELECT m.name FROM taste_cast_moved m WHERE m.held = characters.name)
WHERE name IN (SELECT held FROM taste_cast_moved WHERE name <> '');
UPDATE OR IGNORE characters SET name = (SELECT m.name || ' ' || (m.place + 1) FROM taste_cast_moved m WHERE m.held = characters.name)
WHERE name IN (SELECT held FROM taste_cast_moved);
UPDATE characters SET name = (SELECT trim(m.name || ' ' || held) FROM taste_cast_moved m WHERE m.held = characters.name)
WHERE name IN (SELECT held FROM taste_cast_moved);

UPDATE taste_profiles SET value = json_set(json_remove(value, '$.cast'), '$.characters', json((
    SELECT json_group_array(character_id) FROM (SELECT character_id FROM taste_cast_moved m
        WHERE m.account_id = taste_profiles.account_id GROUP BY character_id ORDER BY min(place)))))
WHERE json_type(value, '$.cast') IS NOT NULL;
DROP TABLE taste_cast_moved;
