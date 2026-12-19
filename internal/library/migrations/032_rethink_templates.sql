-- Remap account preferences and pending jobs pointing to retired unedited Improve Prompt
-- built-ins to Enhance; any retired template a user customised stays intact.
-- Unedited retired built-in records themselves are cleaned up by seedTemplates using
-- library_style_seeds.
UPDATE account_preferences SET value = json_set(value, '$.enhance', 'improve:enhance')
WHERE value->>'$.enhance' IN ('improve:photographic', 'improve:portrait', 'improve:cinematic', 'improve:illustration')
  AND NOT EXISTS (
    SELECT 1 FROM library_item_versions v
    WHERE v.owner_id=0 AND v.kind='styles' AND v.id=account_preferences.value->>'$.enhance' AND v.saved_by IS NOT NULL
  );

UPDATE jobs SET enhance = 'improve:enhance'
WHERE status IN ('queued', 'failed')
  AND enhance IN ('improve:photographic', 'improve:portrait', 'improve:cinematic', 'improve:illustration')
  AND NOT EXISTS (
    SELECT 1 FROM library_item_versions v
    WHERE v.owner_id=0 AND v.kind='styles' AND v.id=jobs.enhance AND v.saved_by IS NOT NULL
  );
