-- Each item and job names one origin (who asked), an optional reference within it (a conversation,
-- a project, a comparison or a URL) and the action that made it from its parent; source folds into
-- origin and action. The old origin columns' checks can't widen, so new columns replace them.
ALTER TABLE media ADD COLUMN origin_next TEXT NOT NULL DEFAULT 'composer'
    CHECK (origin_next IN ('composer','chat','mcp','dream','compare','upload','share','import','civitai','reddit'));
ALTER TABLE media ADD COLUMN origin_ref TEXT NOT NULL DEFAULT '';
ALTER TABLE media ADD COLUMN action TEXT NOT NULL DEFAULT ''
    CHECK (action IN ('','edit','recreate','animate','extend','upscale','frame','video-edit'));

UPDATE media SET origin_next = CASE
    WHEN origin = 'dream' THEN 'dream'
    -- Legacy's chat was LibreChat over MCP; Studio's own chat names no client.
    WHEN origin = 'chat' AND (origin_detail <> '' OR legacy_key IS NOT NULL) THEN 'mcp'
    WHEN origin = 'chat' THEN 'chat'
    WHEN source = 'upload' THEN 'upload'
    WHEN source = 'import' AND set_id LIKE 'reddit:%' THEN 'reddit'
    WHEN source = 'import' THEN 'import'
    ELSE 'composer' END,
  origin_detail = CASE WHEN origin = 'chat' AND origin_detail = '' AND legacy_key IS NOT NULL THEN 'LibreChat' ELSE origin_detail END,
  action = CASE
    WHEN source = 'frame' THEN 'frame'
    WHEN source = 'edit' THEN 'video-edit'
    WHEN id IN (SELECT upscale_id FROM media WHERE upscale_id IS NOT NULL) THEN 'upscale'
    WHEN kind = 'video' AND parent_id IN (SELECT id FROM media WHERE kind = 'image') THEN 'animate'
    ELSE '' END;

ALTER TABLE media DROP COLUMN origin;
ALTER TABLE media DROP COLUMN source;
ALTER TABLE media RENAME COLUMN origin_next TO origin;
UPDATE media SET origin_ref = coalesce(params->>'$.source', ''), origin_detail = coalesce('r/' || (params->>'$.subreddit'), '')
WHERE origin = 'reddit';

ALTER TABLE jobs ADD COLUMN origin_next TEXT NOT NULL DEFAULT 'composer'
    CHECK (origin_next IN ('composer','chat','mcp','dream','compare','upload','share','import','civitai','reddit'));
ALTER TABLE jobs ADD COLUMN origin_ref TEXT NOT NULL DEFAULT '';
ALTER TABLE jobs ADD COLUMN action TEXT NOT NULL DEFAULT ''
    CHECK (action IN ('','edit','recreate','animate','extend','upscale','frame','video-edit'));
UPDATE jobs SET origin_next = CASE
    WHEN origin = 'chat' AND origin_detail <> '' THEN 'mcp'
    WHEN origin IN ('chat','dream') THEN origin
    ELSE 'composer' END,
  action = CASE WHEN kind = 'upscale' THEN 'upscale' ELSE '' END;
ALTER TABLE jobs DROP COLUMN origin;
ALTER TABLE jobs RENAME COLUMN origin_next TO origin;

-- Saved views filtered uploads by source; they now name the upload origins. Chat covered MCP and
-- Neither covered Composer.
UPDATE gallery_views SET filters = json_remove(json_set(filters, '$.origins', json(CASE
    WHEN filters->>'$.source' = 'upload' THEN '["upload","share"]'
    ELSE (SELECT json_group_array(m.column2) FROM json_each(filters, '$.origins') e
        JOIN (VALUES ('chat','chat'), ('chat','mcp'), ('dream','dream'), ('other','composer')) m ON m.column1 = e.value) END)), '$.source')
WHERE filters->>'$.source' IS NOT NULL OR json_type(filters, '$.origins') = 'array';
UPDATE gallery_views SET filters = json_remove(filters, '$.origins') WHERE filters->'$.origins' = '[]';
