-- A variant keeps the request it asked for by Studio's names, as a job submission takes it, rather
-- than by Radiance's with Studio's own settings beside them.
CREATE TEMP TABLE variant_loras AS
WITH adapters AS (
    SELECT rowid AS id, request, CASE WHEN json_type(request, '$.loras') IS NOT NULL THEN '$.loras' ELSE '$.lora' END AS path
    FROM comparison_variants
), entries AS (
    -- A list of entries, or a lone entry.
    SELECT a.id, a.request, CAST(e.key AS INTEGER) AS position, e.type, e.value FROM adapters a, json_each(a.request, a.path) e
    WHERE json_type(a.request, a.path) = 'array'
    UNION ALL
    SELECT a.id, a.request, 0, json_type(a.request, a.path),
        CASE json_type(a.request, a.path) WHEN 'text' THEN a.request ->> a.path ELSE a.request -> a.path END FROM adapters a
    WHERE json_type(a.request, a.path) = 'text' OR json_type(a.request, a.path || '.name') IS NOT NULL
), named AS (
    SELECT id, request, position,
        CASE WHEN type = 'object' THEN value ->> 'name'
            WHEN value GLOB '*:[0-9.-]*' THEN substr(value, 1, instr(value, ':') - 1) ELSE value END AS name,
        CASE WHEN type = 'object' THEN coalesce(value ->> 'strength', value ->> 'weight', value ->> 'scale', 1)
            WHEN value GLOB '*:[0-9.-]*' THEN CAST(substr(value, instr(value, ':') + 1) AS REAL) ELSE 1 END AS strength
    FROM entries WHERE type = 'text' OR type = 'object' AND coalesce(value ->> 'enabled', 1) <> 0
    UNION ALL
    -- A map of name to strength.
    SELECT a.id, a.request, 0, e.key, e.value FROM adapters a, json_each(a.request, a.path) e
    WHERE json_type(a.request, a.path) = 'object' AND json_type(a.request, a.path || '.name') IS NULL AND e.type IN ('integer', 'real')
)
SELECT id, json_group_array(json(json_patch('{}', json_object('name', trim(name), 'strength', strength, 'triggers',
    CASE WHEN json_type(request, '$.loraTriggers."' || trim(name) || '"') = 'array' THEN json(request -> ('$.loraTriggers."' || trim(name) || '"')) END)))
    ORDER BY position, name) AS loras
FROM named WHERE trim(coalesce(name, '')) <> '' AND strength <> 0 GROUP BY id;

CREATE TEMP TABLE variant_references AS
SELECT id, json_group_array(json_object('id', CAST(ref AS INTEGER), 'role', CASE WHEN role IN ('reference', 'start', 'end') THEN role
    WHEN kind = 'video' THEN 'start' ELSE 'reference' END) ORDER BY position) AS refs
FROM (SELECT v.rowid AS id, v.kind, CAST(r.key AS INTEGER) AS position, CASE r.type WHEN 'object' THEN r.value ->> 'id' ELSE r.value END AS ref,
    coalesce(nullif(v.request ->> ('$.referenceRoles[' || r.key || ']'), ''), CASE r.type WHEN 'object' THEN r.value ->> 'role' END) AS role
    FROM comparison_variants v, json_each(v.request, '$.referenceIds') r WHERE json_type(v.request, '$.referenceIds') = 'array')
WHERE CAST(ref AS INTEGER) > 0 GROUP BY id;

UPDATE comparison_variants SET request = json_patch('{}', json_object(
    'prompt', CASE WHEN json_type(request, '$.prompt') = 'text' THEN nullif(request ->> '$.prompt', '') END,
    'steps', coalesce(CASE WHEN json_type(request, '$.num_inference_steps') = 'integer' THEN request -> '$.num_inference_steps' END,
        CASE WHEN json_type(request, '$.steps') = 'integer' THEN request -> '$.steps' END),
    'guidance', CASE WHEN json_type(request, '$.guidance_scale') IN ('integer', 'real') THEN request -> '$.guidance_scale' END,
    'negative', CASE WHEN json_type(request, '$.negative_prompt') = 'text' THEN nullif(request ->> '$.negative_prompt', '') END,
    -- A negative seed asked Radiance for a random one.
    'seed', CASE WHEN json_type(request, '$.seed') = 'integer' AND request ->> '$.seed' >= 0 THEN request -> '$.seed' END,
    'size', CASE WHEN json_type(request, '$.size') = 'text' THEN nullif(request ->> '$.size', '') END,
    'aspect', CASE WHEN json_type(request, '$.aspect_ratio') = 'text' THEN nullif(request ->> '$.aspect_ratio', '') END,
    'seconds', coalesce(CASE WHEN json_type(request, '$.seconds') IN ('integer', 'real') THEN request -> '$.seconds'
        WHEN json_type(request, '$.seconds') = 'text' AND CAST(request ->> '$.seconds' AS REAL) > 0 THEN CAST(request ->> '$.seconds' AS REAL) END,
        CASE WHEN json_type(request, '$.duration') IN ('integer', 'real') THEN request -> '$.duration' END),
    'count', CASE WHEN json_type(request, '$.n') = 'integer' THEN request -> '$.n' END,
    'sampler', CASE WHEN json_type(request, '$.sampler') = 'text' THEN nullif(request ->> '$.sampler', '') END,
    'scheduler', CASE WHEN json_type(request, '$.scheduler') = 'text' THEN nullif(request ->> '$.scheduler', '') END,
    'quality', CASE WHEN json_type(request, '$.quality') = 'text' THEN nullif(request ->> '$.quality', '') END,
    'resolution', CASE WHEN json_type(request, '$.resolution') = 'text' THEN nullif(request ->> '$.resolution', '') END,
    'background', CASE WHEN json_type(request, '$.background') = 'text' THEN nullif(request ->> '$.background', '') END,
    'loras', json((SELECT loras FROM variant_loras l WHERE l.id = comparison_variants.rowid)),
    'references', json((SELECT refs FROM variant_references r WHERE r.id = comparison_variants.rowid)),
    'mask', CASE WHEN json_type(request, '$.mask') = 'text' THEN nullif(request ->> '$.mask', '') END,
    'upscaleAfter', CASE WHEN json_type(request, '$.upscaleAfter') = 'true' THEN json('true') END,
    'enhance', CASE WHEN json_type(request, '$.enhance') = 'text' THEN nullif(request ->> '$.enhance', '') END));
DROP TABLE variant_loras;
DROP TABLE variant_references;
