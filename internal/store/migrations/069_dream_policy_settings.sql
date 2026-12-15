-- Dream Policy became the Dream plugin's settings. Studio reads stored settings before plugins
-- migrate, so the policy moves here, where its values apply from the first start after it.
CREATE TABLE IF NOT EXISTS dream_policy (
    id INTEGER PRIMARY KEY CHECK(id=1),
    image_limit INTEGER NOT NULL,
    video_limit INTEGER NOT NULL,
    unseen_limit INTEGER,
    hard_ceiling INTEGER,
    override TEXT CHECK (override IN ('', 'on', 'off')),
    image_idle_minutes INTEGER,
    image_switch_minutes INTEGER,
    video_idle_minutes INTEGER,
    version INTEGER NOT NULL DEFAULT 1
);
INSERT INTO studio_settings(key,value)
SELECT key, value FROM (
    SELECT 'plugins.dream.image-daily-limit' AS key, CAST(image_limit AS TEXT) AS value FROM dream_policy
    UNION ALL SELECT 'plugins.dream.video-daily-limit', CAST(video_limit AS TEXT) FROM dream_policy
    UNION ALL SELECT 'plugins.dream.unseen-limit', CAST(unseen_limit AS TEXT) FROM dream_policy
    UNION ALL SELECT 'plugins.dream.hard-ceiling', iif(hard_ceiling, 'true', 'false') FROM dream_policy WHERE hard_ceiling IS NOT NULL
    UNION ALL SELECT 'plugins.dream.override', json_quote(nullif(override, '')) FROM dream_policy WHERE nullif(override, '') IS NOT NULL
    UNION ALL SELECT 'plugins.dream.image-idle-minutes', CAST(image_idle_minutes AS TEXT) FROM dream_policy
    UNION ALL SELECT 'plugins.dream.image-switch-minutes', CAST(image_switch_minutes AS TEXT) FROM dream_policy
    UNION ALL SELECT 'plugins.dream.video-idle-minutes', CAST(video_idle_minutes AS TEXT) FROM dream_policy
) WHERE value IS NOT NULL
ON CONFLICT(key) DO UPDATE SET value=excluded.value, version=version+1;
DROP TABLE dream_policy;
