-- Shapes become orientations: a width-over-height ratio within 0.9–1.1 is square, a wider one
-- landscape and a taller one portrait. Shapes meeting in one orientation merge, never if any was,
-- and one both liked and disliked stays liked.
CREATE TEMP TABLE shape_refs AS
SELECT p.account_id, side.key AS side, r.key AS n, r.value ->> 'kind' AS kind,
    CASE WHEN r.value ->> 'kind' != 'shapes' THEN r.value ->> 'id'
        WHEN CAST(r.value ->> 'id' AS REAL) > 1.1 THEN 'landscape'
        WHEN CAST(r.value ->> 'id' AS REAL) < 0.9 THEN 'portrait'
        ELSE 'square' END AS id,
    coalesce(r.value ->> 'never', 0) AS never
FROM taste_profiles p, json_each(p.value) side, json_each(side.value, '$.refs') r
WHERE side.key IN ('likes', 'dislikes');

DELETE FROM shape_refs AS d WHERE d.side = 'dislikes' AND d.kind = 'shapes'
    AND EXISTS (SELECT 1 FROM shape_refs l WHERE l.account_id = d.account_id AND l.side = 'likes' AND l.kind = 'shapes' AND l.id = d.id);

UPDATE taste_profiles AS p SET value = json_set(p.value,
    '$.likes.refs', json((SELECT json_group_array(json(ref)) FROM (
        SELECT CASE WHEN max(never) THEN json_object('kind', kind, 'id', id, 'never', json('true'))
            ELSE json_object('kind', kind, 'id', id) END ref
        FROM shape_refs WHERE account_id = p.account_id AND side = 'likes' GROUP BY kind, id ORDER BY min(n)))),
    '$.dislikes.refs', json((SELECT json_group_array(json(ref)) FROM (
        SELECT CASE WHEN max(never) THEN json_object('kind', kind, 'id', id, 'never', json('true'))
            ELSE json_object('kind', kind, 'id', id) END ref
        FROM shape_refs WHERE account_id = p.account_id AND side = 'dislikes' GROUP BY kind, id ORDER BY min(n)))))
WHERE EXISTS (SELECT 1 FROM shape_refs WHERE account_id = p.account_id AND kind = 'shapes');

DROP TABLE shape_refs;
