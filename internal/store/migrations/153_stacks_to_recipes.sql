-- A recipe with no kind or model is LoRAs alone, which run on any model that takes them.
CREATE TABLE new_recipes (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    name TEXT NOT NULL COLLATE NOCASE,
    kind TEXT NOT NULL CHECK (kind IN ('', 'image', 'video', 'audio')),
    model TEXT NOT NULL,
    settings TEXT NOT NULL CHECK (json_valid(settings)),
    PRIMARY KEY(account_id, name)
) WITHOUT ROWID;
INSERT INTO new_recipes SELECT account_id, name, kind, model, settings FROM recipes;
DROP TABLE recipes;
ALTER TABLE new_recipes RENAME TO recipes;

-- Each saved LoRA stack becomes one under its name, or, where a recipe has that name, the name and
-- the first free number from 2, kept within 60 characters. A LoRA saved without a strength runs at 1.
WITH RECURSIVE stacks AS MATERIALIZED (
    SELECT p.account_id, s.key AS position, s.value->>'$.name' AS name, json_object('loras', json((
        SELECT json_group_array(json(iif(l.value->>'$.strength' IS NULL, json_set(l.value, '$.strength', 1), l.value)) ORDER BY l.key)
        FROM json_each(s.value, '$.loras') l
    ))) AS settings
    FROM account_preferences p, json_each(p.value, '$.loraStacks') s
    WHERE s.type = 'object'
), taken AS MATERIALIZED (
    SELECT account_id, name FROM recipes UNION ALL SELECT account_id, name FROM stacks
), clashing AS MATERIALIZED (
    SELECT s.account_id, s.position, rtrim(substr(s.name, 1, 56)) AS base,
        row_number() OVER (PARTITION BY s.account_id, rtrim(substr(s.name, 1, 56)) COLLATE NOCASE ORDER BY s.position) AS place
    FROM stacks s JOIN recipes r ON r.account_id = s.account_id AND r.name = s.name
), numbers(n) AS (
    SELECT 2 UNION ALL SELECT n + 1 FROM numbers WHERE n < 250
), free AS MATERIALIZED (
    SELECT c.account_id, c.position, n, c.place, row_number() OVER (PARTITION BY c.account_id, c.position ORDER BY n) AS rank
    FROM clashing c, numbers
    WHERE NOT EXISTS (SELECT 1 FROM taken t WHERE t.account_id = c.account_id AND t.name = c.base || ' ' || n COLLATE NOCASE)
)
INSERT INTO recipes(account_id, name, kind, model, settings)
SELECT s.account_id, coalesce(c.base || ' ' || f.n, s.name), '', '', s.settings
FROM stacks s
LEFT JOIN clashing c ON c.account_id = s.account_id AND c.position = s.position
LEFT JOIN free f ON f.account_id = c.account_id AND f.position = c.position AND f.rank = f.place;

UPDATE account_preferences SET value = json_remove(value, '$.loraStacks') WHERE json_type(value, '$.loraStacks') IS NOT NULL;
