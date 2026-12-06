-- Civitai LoRA imports were keyed civitai:<model> or civitai:version:<version>; they take the
-- adapter name their install produces: the version's primary model file without .safetensors.
CREATE TEMP TABLE civitai_lora_keys AS
SELECT i.id AS old_id, v.value->>'id' AS version_id, i.data->'civitai'->>'id' AS model_id,
    (SELECT CASE WHEN f.value->>'name' LIKE '%.safetensors' THEN substr(f.value->>'name', 1, length(f.value->>'name') - 12)
        ELSE f.value->>'name' END
     FROM json_each(v.value->'files') f WHERE f.value->>'type'='Model'
     ORDER BY f.value->>'primary' DESC, f.key LIMIT 1) AS new_id
FROM library_items i, json_each(i.data->'civitai'->'modelVersions') v
WHERE i.owner_id=0 AND i.kind='loras' AND i.id LIKE 'civitai:%'
    AND (v.value->>'id'=i.data->>'versionId' OR (coalesce(i.data->>'versionId', 0)=0 AND v.key=0));

DELETE FROM civitai_lora_keys WHERE coalesce(new_id, '')='';

-- A LoRA already recorded under its adapter name, or imported twice, keeps one record, which
-- takes the Civitai IDs it lacks so its updates can be checked.
UPDATE library_items SET version=version+1,
    data=(SELECT json_set(library_items.data, '$.modelId', k.model_id, '$.versionId', k.version_id)
        FROM civitai_lora_keys k WHERE k.new_id=library_items.id ORDER BY k.old_id LIMIT 1)
WHERE owner_id=0 AND kind='loras' AND data->>'modelId' IS NULL AND id IN (SELECT new_id FROM civitai_lora_keys);
DELETE FROM library_items WHERE owner_id=0 AND kind='loras' AND id IN (
    SELECT old_id FROM civitai_lora_keys k
    WHERE EXISTS (SELECT 1 FROM library_items i WHERE i.owner_id=0 AND i.kind='loras' AND i.id=k.new_id)
        OR EXISTS (SELECT 1 FROM civitai_lora_keys o WHERE o.new_id=k.new_id AND o.old_id<k.old_id));
DELETE FROM civitai_lora_keys WHERE old_id NOT IN (SELECT id FROM library_items WHERE owner_id=0 AND kind='loras');

UPDATE OR REPLACE library_item_versions SET id=(SELECT new_id FROM civitai_lora_keys WHERE old_id=id)
WHERE owner_id=0 AND kind='loras' AND id IN (SELECT old_id FROM civitai_lora_keys);

UPDATE library_items SET version=version+1,
    id=(SELECT new_id FROM civitai_lora_keys WHERE old_id=id),
    data=(SELECT json_set(data, '$.modelId', model_id, '$.versionId', version_id) FROM civitai_lora_keys WHERE old_id=id)
WHERE owner_id=0 AND kind='loras' AND id IN (SELECT old_id FROM civitai_lora_keys);

DROP TABLE civitai_lora_keys;
