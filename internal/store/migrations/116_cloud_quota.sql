-- Studio's daily cloud limit and Dream's separate model lists and placement are gone: Dream has one
-- list of models, and the provider's quota holds cloud work.
DELETE FROM studio_settings WHERE key IN ('plugins.cloud.daily-limit','plugins.dream.image-models','plugins.dream.video-models',
    'plugins.dream.images','plugins.dream.videos');
