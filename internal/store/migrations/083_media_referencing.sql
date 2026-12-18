-- Finds the imports that took an item as a reference without reading every item's settings.
CREATE INDEX IF NOT EXISTS media_referencing ON media(account_id) WHERE job_id IS NULL AND settings ->> '$.references' IS NOT NULL;
