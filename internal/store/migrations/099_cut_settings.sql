-- Dream's three idle delays became one, the longest stored. The hard ceiling is always on, and
-- the settings Settings no longer shows are set in studio.yaml alone.
INSERT INTO studio_settings(key,value)
SELECT 'plugins.dream.idle-minutes', CAST(max(CAST(value AS INTEGER)) AS TEXT) FROM studio_settings
WHERE key IN ('plugins.dream.image-idle-minutes','plugins.dream.image-switch-minutes','plugins.dream.video-idle-minutes')
HAVING count(*)>0;
DELETE FROM studio_settings WHERE key IN (
    'assistant.fallback-model',
    'auth.password-sign-in',
    'background.captions',
    'background.dream-proposals',
    'background.dream-reviews',
    'background.embeddings',
    'background.idle-minutes',
    'background.max-per-minute',
    'background.titles',
    'generation.audio-runs',
    'generation.cloud-runs',
    'generation.pause-after-failures',
    'generation.pause-minutes',
    'generation.retry-attempts',
    'generation.retry-delay-seconds',
    'generation.upscale-runs',
    'plugins.civitai.url',
    'plugins.dream.hard-ceiling',
    'plugins.dream.image-idle-minutes',
    'plugins.dream.image-switch-minutes',
    'plugins.dream.video-idle-minutes',
    'plugins.reddit.redlib-link-url'
);
