-- A model's family comes from its Radiance card, not its Library record.
UPDATE library_items SET data = json_remove(data, '$.family') WHERE kind = 'models' AND data -> '$.family' IS NOT NULL;
UPDATE library_item_versions SET data = json_remove(data, '$.family') WHERE kind = 'models' AND data -> '$.family' IS NOT NULL;
UPDATE library_proposals SET entry = json_remove(entry, '$.data.family') WHERE entry ->> '$.kind' = 'models' AND entry -> '$.data.family' IS NOT NULL;
UPDATE model_capabilities SET family = NULL;
