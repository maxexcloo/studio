-- Each save of a setting counts up its version, so an edit can name the version it read.
ALTER TABLE studio_settings ADD COLUMN version INTEGER NOT NULL DEFAULT 1;

-- Where Work Runs names Dream's local backend radiance, as Dream's cards do.
UPDATE studio_settings SET value=json_set(value,'$.dreamImageBackend','radiance')
    WHERE key='work' AND value->>'$.dreamImageBackend'='local';
UPDATE studio_settings SET value=json_set(value,'$.dreamVideoBackend','radiance')
    WHERE key='work' AND value->>'$.dreamVideoBackend'='local';
