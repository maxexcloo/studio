-- The previous app's model profiles, imported as custom:<profile>, name no model Radiance serves.
CREATE TEMP TABLE legacy_models AS
SELECT DISTINCT id FROM library_items WHERE kind='models' AND id='custom:' || (data->>'legacyProfile');

DELETE FROM library_item_versions WHERE kind='models' AND id IN (SELECT id FROM legacy_models);
DELETE FROM library_items WHERE kind='models' AND id IN (SELECT id FROM legacy_models);
DELETE FROM model_capabilities WHERE card IS NULL AND model IN (SELECT id FROM legacy_models);
DELETE FROM restricted_models WHERE model IN (SELECT id FROM legacy_models);
UPDATE account_groups SET models=(SELECT json_group_array(value) FROM json_each(account_groups.models)
    WHERE value NOT IN (SELECT id FROM legacy_models))
WHERE EXISTS (SELECT 1 FROM json_each(account_groups.models) WHERE value IN (SELECT id FROM legacy_models));

DROP TABLE legacy_models;
