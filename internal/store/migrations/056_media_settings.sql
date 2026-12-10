-- An item records what made it as typed settings by Studio's names and its fallback as columns;
-- only an item no job made, such as an import, keeps the metadata it arrived with. Studio writes
-- media_loras itself as it saves an item.
ALTER TABLE media ADD COLUMN settings TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(settings) AND json_type(settings) = 'object');
ALTER TABLE media ADD COLUMN fallback TEXT NOT NULL DEFAULT '';
ALTER TABLE media ADD COLUMN source_metadata TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(source_metadata) AND json_type(source_metadata) = 'object');

CREATE TEMP TABLE media_lora_settings AS
WITH adapters AS (
    SELECT id, params, CASE WHEN json_type(params, '$.loras') IS NOT NULL THEN '$.loras' ELSE '$.lora' END AS path FROM media
), entries AS (
    -- A list of entries, or a lone entry.
    SELECT a.id, a.params, CAST(e.key AS INTEGER) AS position, e.type, e.value FROM adapters a, json_each(a.params, a.path) e
    WHERE json_type(a.params, a.path) = 'array'
    UNION ALL
    SELECT a.id, a.params, 0, json_type(a.params, a.path),
        CASE json_type(a.params, a.path) WHEN 'text' THEN a.params ->> a.path ELSE a.params -> a.path END FROM adapters a
    WHERE json_type(a.params, a.path) = 'text' OR json_type(a.params, a.path || '.name') IS NOT NULL
), named AS (
    SELECT id, params, position,
        CASE WHEN type = 'object' THEN value ->> 'name'
            WHEN value GLOB '*:[0-9.-]*' THEN substr(value, 1, instr(value, ':') - 1) ELSE value END AS name,
        CASE WHEN type = 'object' THEN coalesce(value ->> 'strength', value ->> 'weight', value ->> 'scale', 1)
            WHEN value GLOB '*:[0-9.-]*' THEN CAST(substr(value, instr(value, ':') + 1) AS REAL) ELSE 1 END AS strength
    FROM entries WHERE type = 'text' OR type = 'object' AND coalesce(value ->> 'enabled', 1) <> 0
    UNION ALL
    -- A map of name to strength.
    SELECT a.id, a.params, 0, e.key, e.value FROM adapters a, json_each(a.params, a.path) e
    WHERE json_type(a.params, a.path) = 'object' AND json_type(a.params, a.path || '.name') IS NULL AND e.type IN ('integer', 'real')
)
SELECT id, json_group_array(json(json_patch('{}', json_object('name', trim(name), 'strength', strength, 'triggers',
    CASE WHEN json_type(params, '$.loraTriggers."' || trim(name) || '"') = 'array' THEN json(params -> ('$.loraTriggers."' || trim(name) || '"')) END)))
    ORDER BY position, name) AS loras
FROM named WHERE trim(coalesce(name, '')) <> '' AND strength <> 0 GROUP BY id;

CREATE TEMP TABLE media_reference_settings AS
SELECT id, json_group_array(json_object('id', CAST(ref AS INTEGER), 'role', CASE WHEN role IN ('reference', 'start', 'end') THEN role
    WHEN kind = 'video' THEN 'start' ELSE 'reference' END) ORDER BY position) AS refs
FROM (SELECT m.id, m.kind, CAST(r.key AS INTEGER) AS position, CASE r.type WHEN 'object' THEN r.value ->> 'id' ELSE r.value END AS ref,
    coalesce(nullif(m.params ->> ('$.referenceRoles[' || r.key || ']'), ''), CASE r.type WHEN 'object' THEN r.value ->> 'role' END) AS role
    FROM media m, json_each(m.params, '$.referenceIds') r WHERE json_type(m.params, '$.referenceIds') = 'array')
WHERE CAST(ref AS INTEGER) > 0 GROUP BY id;

UPDATE media SET
    settings = json_patch('{}', json_object(
        'steps', coalesce(CASE WHEN json_type(params, '$.num_inference_steps') = 'integer' THEN params -> '$.num_inference_steps' END,
            CASE WHEN json_type(params, '$.steps') = 'integer' THEN params -> '$.steps' END),
        'guidance', CASE WHEN json_type(params, '$.guidance_scale') IN ('integer', 'real') THEN params -> '$.guidance_scale' END,
        'negative', CASE WHEN json_type(params, '$.negative_prompt') = 'text' THEN nullif(params ->> '$.negative_prompt', '') END,
        'seed', CASE WHEN json_type(params, '$.seed') = 'integer' THEN params -> '$.seed' END,
        'size', CASE WHEN json_type(params, '$.size') = 'text' THEN nullif(params ->> '$.size', '') END,
        'aspect', CASE WHEN json_type(params, '$.aspect_ratio') = 'text' THEN nullif(params ->> '$.aspect_ratio', '') END,
        'seconds', coalesce(CASE WHEN json_type(params, '$.seconds') IN ('integer', 'real') THEN params -> '$.seconds'
            WHEN json_type(params, '$.seconds') = 'text' AND CAST(params ->> '$.seconds' AS REAL) > 0 THEN CAST(params ->> '$.seconds' AS REAL) END,
            CASE WHEN json_type(params, '$.duration') IN ('integer', 'real') THEN params -> '$.duration' END),
        'count', CASE WHEN json_type(params, '$.n') = 'integer' THEN params -> '$.n' END,
        'sampler', CASE WHEN json_type(params, '$.sampler') = 'text' THEN nullif(params ->> '$.sampler', '') END,
        'scheduler', CASE WHEN json_type(params, '$.scheduler') = 'text' THEN nullif(params ->> '$.scheduler', '') END,
        'quality', CASE WHEN json_type(params, '$.quality') = 'text' THEN nullif(params ->> '$.quality', '') END,
        'resolution', CASE WHEN json_type(params, '$.resolution') = 'text' THEN nullif(params ->> '$.resolution', '') END,
        'background', CASE WHEN json_type(params, '$.background') = 'text' THEN nullif(params ->> '$.background', '') END,
        'served', CASE WHEN json_type(params, '$.served') = 'text' THEN nullif(params ->> '$.served', '') END,
        'loras', json((SELECT loras FROM media_lora_settings l WHERE l.id = media.id)),
        'references', json((SELECT refs FROM media_reference_settings r WHERE r.id = media.id)))),
    fallback = CASE WHEN json_type(params, '$.fallbackFrom.message') = 'text' AND params ->> '$.fallbackFrom.message' <> ''
            THEN params ->> '$.fallbackFrom.message'
        WHEN json_type(params, '$.fallbackFrom.model') = 'text' AND params ->> '$.fallbackFrom.model' <> ''
            THEN 'Ran locally instead of ' || (params ->> '$.fallbackFrom.model') || coalesce(': ' || nullif(params ->> '$.fallbackFrom.reason', ''), '')
        ELSE '' END,
    source_metadata = CASE WHEN job_id IS NULL AND json_type(params) = 'object' THEN params ELSE '{}' END;
DROP TABLE media_lora_settings;
DROP TABLE media_reference_settings;

DROP TRIGGER media_loras_insert;
DROP TRIGGER media_loras_update;
DROP VIEW media_lora_names;
ALTER TABLE media DROP COLUMN params;
