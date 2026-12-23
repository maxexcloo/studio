-- The cloud plugin's two local fallback settings become each cloud model's own Local Fallback, on
-- the Library record of every cloud model that has run here. A record made here is named by its
-- ID, which reads as the cloud's own name for the model until someone gives it one.
INSERT INTO library_items(owner_id,kind,id,name,description,data,uncensored,version)
SELECT 0, 'models', used.model, used.model, '', json_object('kind', setting.kind, 'fallback', setting.value ->> '$'), 0, 1
FROM (SELECT 'image' AS kind, value FROM studio_settings WHERE key='plugins.cloud.fallback.image'
      UNION ALL
      SELECT 'video', value FROM studio_settings WHERE key='plugins.cloud.fallback.video') setting
JOIN (SELECT model FROM media UNION SELECT model FROM jobs) used
  ON used.model = 'grok-imagine-' || setting.kind OR used.model LIKE 'grok-imagine-' || setting.kind || '-%'
WHERE true
ON CONFLICT(owner_id,kind,id) DO UPDATE SET data=json_set(data, '$.fallback', excluded.data ->> '$.fallback'), version=version+1;

DELETE FROM studio_settings WHERE key IN ('plugins.cloud.fallback.image', 'plugins.cloud.fallback.video');
