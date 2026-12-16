-- Library's LoRA stars become Taste likes and its hides dislikes; the table is made where Library never ran.
CREATE TABLE IF NOT EXISTS library_lora_ratings (account_id INTEGER, name TEXT, rating TEXT, updated_at INTEGER);
INSERT INTO taste_profiles
SELECT DISTINCT account_id, '{"likes":{"text":"","refs":[]},"dislikes":{"text":"","refs":[]},"areas":["dream","suggestions"]}'
FROM library_lora_ratings WHERE true
ON CONFLICT(account_id) DO NOTHING;
UPDATE taste_profiles SET value=json_set(value,
    '$.likes.refs', (SELECT json_group_array(json(v)) FROM (
        SELECT value AS v FROM json_each(taste_profiles.value, '$.likes.refs')
        UNION ALL SELECT json_object('kind', 'loras', 'id', r.name) FROM library_lora_ratings r
        WHERE r.account_id=taste_profiles.account_id AND r.rating='star'
        AND NOT EXISTS (SELECT 1 FROM json_each(taste_profiles.value, '$.likes.refs') e WHERE e.value->>'kind'='loras' AND e.value->>'id'=r.name))),
    '$.dislikes.refs', (SELECT json_group_array(json(v)) FROM (
        SELECT value AS v FROM json_each(taste_profiles.value, '$.dislikes.refs')
        UNION ALL SELECT json_object('kind', 'loras', 'id', r.name) FROM library_lora_ratings r
        WHERE r.account_id=taste_profiles.account_id AND r.rating='hide'
        AND NOT EXISTS (SELECT 1 FROM json_each(taste_profiles.value, '$.dislikes.refs') e WHERE e.value->>'kind'='loras' AND e.value->>'id'=r.name))))
WHERE account_id IN (SELECT account_id FROM library_lora_ratings);
DROP TABLE library_lora_ratings;
