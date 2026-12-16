-- A model record's legacyProfile is the profile id the old apps stored on media; it becomes one of
-- the record's aliases, which name media by former spellings.
UPDATE library_items SET data=json_remove(json_set(data,'$.aliases',json_array(data->>'$.legacyProfile')),'$.legacyProfile')
WHERE kind='models' AND json_type(data,'$.legacyProfile')='text';
