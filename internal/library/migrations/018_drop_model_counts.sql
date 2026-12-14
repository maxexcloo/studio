-- A request's image count comes from Settings › Defaults, not the model's record.
UPDATE library_items SET data = json_remove(data, '$.defaults.n') WHERE kind = 'models' AND data -> '$.defaults.n' IS NOT NULL;
UPDATE library_item_versions SET data = json_remove(data, '$.defaults.n') WHERE kind = 'models' AND data -> '$.defaults.n' IS NOT NULL;
UPDATE library_proposals SET entry = json_remove(entry, '$.data.defaults.n') WHERE entry -> '$.data.defaults.n' IS NOT NULL;
