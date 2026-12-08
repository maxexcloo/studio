-- Taste Notes and each area's guidance, labelled, become Likes text; Favourites and Prefer Less
-- become Likes' and Dislikes' picks, each Exclusion a Dislikes word marked never, and each area's
-- switch an entry in areas.
WITH areas(name, label, on_by_default) AS (VALUES
    ('chats', 'Chats', 0), ('dream', 'Dream', 1), ('suggestions', 'Suggestions', 1), ('writing', 'Prompt writing', 0))
UPDATE taste_profiles AS p SET value = json_object(
    'likes', json_object(
        'text', coalesce((SELECT group_concat(part, char(10) || char(10)) FROM (
            SELECT 0 n, p.value ->> '$.notes' part
            UNION ALL SELECT row_number() OVER (ORDER BY label), label || ' guidance: ' || nullif(p.value ->> ('$.areas.' || name || '.guidance'), '')
            FROM areas ORDER BY n) WHERE part != ''), ''),
        'refs', json((SELECT json_group_array(json_object('kind', k.key, 'id', v.value))
            FROM json_each(p.value, '$.favourites') k, json_each(k.value) v WHERE json_type(k.value) = 'array'))),
    'dislikes', json_object('text', '',
        'refs', json((SELECT json_group_array(json(ref)) FROM (
            SELECT json_object('kind', k.key, 'id', v.value) ref
            FROM json_each(p.value, '$.less') k, json_each(k.value) v WHERE json_type(k.value) = 'array'
            UNION ALL SELECT json_object('kind', 'words', 'id', e.value, 'never', json('true'))
            FROM json_each(p.value, '$.exclusions') e WHERE json_type(p.value, '$.exclusions') = 'array')))),
    'areas', json((SELECT json_group_array(name) FROM areas
        WHERE coalesce(p.value ->> ('$.areas.' || name || '.taste'), on_by_default)))
);
