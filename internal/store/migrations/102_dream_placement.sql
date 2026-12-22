-- Where Dream makes its images and videos moved from Settings › Models' defaults to the Dream
-- plugin's settings, which default to Radiance.
INSERT OR IGNORE INTO studio_settings(key,value)
SELECT 'plugins.dream.images', '"cloud"' FROM studio_settings WHERE key = 'work' AND value->>'$.dreamImageProvider' = 'cloud';
INSERT OR IGNORE INTO studio_settings(key,value)
SELECT 'plugins.dream.videos', '"cloud"' FROM studio_settings WHERE key = 'work' AND value->>'$.dreamVideoProvider' = 'cloud';
UPDATE studio_settings SET value = json_remove(value, '$.dreamImageProvider', '$.dreamVideoProvider') WHERE key = 'work';
