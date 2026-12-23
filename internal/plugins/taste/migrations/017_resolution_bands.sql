-- Resolutions become the gallery's Size bands, each old tier the band that holds its long edge.
-- Tiers meeting in one band merge, never if any was, and one both liked and disliked stays liked.
CREATE TEMP TABLE resolution_refs AS
SELECT p.account_id, side.key AS side, r.key AS n, r.value ->> 'kind' AS kind,
    CASE WHEN r.value ->> 'kind' != 'resolutions' THEN r.value ->> 'id'
        WHEN r.value ->> 'id' IN ('0.5k', '1k', '480p') THEN 'up-to-1k'
        WHEN r.value ->> 'id' IN ('1.5k', '720p') THEN '1k-1.5k'
        ELSE '1.5k-2k' END AS id,
    coalesce(r.value ->> 'never', 0) AS never
FROM taste_profiles p, json_each(p.value) side, json_each(side.value, '$.refs') r
WHERE side.key IN ('likes', 'dislikes');

DELETE FROM resolution_refs AS d WHERE d.side = 'dislikes' AND d.kind = 'resolutions'
    AND EXISTS (SELECT 1 FROM resolution_refs l WHERE l.account_id = d.account_id AND l.side = 'likes' AND l.kind = 'resolutions' AND l.id = d.id);

UPDATE taste_profiles AS p SET value = json_set(p.value,
    '$.likes.refs', json((SELECT json_group_array(json(ref)) FROM (
        SELECT CASE WHEN max(never) THEN json_object('kind', kind, 'id', id, 'never', json('true'))
            ELSE json_object('kind', kind, 'id', id) END ref
        FROM resolution_refs WHERE account_id = p.account_id AND side = 'likes' GROUP BY kind, id ORDER BY min(n)))),
    '$.dislikes.refs', json((SELECT json_group_array(json(ref)) FROM (
        SELECT CASE WHEN max(never) THEN json_object('kind', kind, 'id', id, 'never', json('true'))
            ELSE json_object('kind', kind, 'id', id) END ref
        FROM resolution_refs WHERE account_id = p.account_id AND side = 'dislikes' GROUP BY kind, id ORDER BY min(n)))))
WHERE EXISTS (SELECT 1 FROM resolution_refs WHERE account_id = p.account_id AND kind = 'resolutions');

DROP TABLE resolution_refs;
