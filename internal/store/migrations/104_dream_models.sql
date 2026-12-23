-- Dream's cloud model lists joined its image and video model lists, Radiance's models first.
INSERT INTO studio_settings(key,value)
SELECT 'plugins.dream.' || kind || '-models', (SELECT json_group_array(value) FROM (
    SELECT value FROM json_each(coalesce((SELECT value FROM studio_settings WHERE key='plugins.dream.' || kind || '-models'),'[]'))
    UNION ALL SELECT value FROM json_each(cloud.value)))
FROM (SELECT 'image' AS kind UNION ALL SELECT 'video') JOIN studio_settings cloud ON cloud.key='plugins.dream.cloud-' || kind || '-models'
WHERE true
ON CONFLICT(key) DO UPDATE SET value=excluded.value,version=version+1;
DELETE FROM studio_settings WHERE key IN ('plugins.dream.cloud-image-models','plugins.dream.cloud-video-models');
-- Dream's writer model lost its default: unset, the While You're Away model writes. A Studio
-- already in use keeps the writer it had.
INSERT OR IGNORE INTO studio_settings(key,value)
SELECT 'plugins.dream.writer-model','"cloud/deepseek-flash-uncensored"' WHERE EXISTS (SELECT 1 FROM accounts);
