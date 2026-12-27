-- `described` names the vision model and caption version a caption was written under, instead of a hash
-- of the instructions' text, so rewording them keeps every caption. Those written so far are current.
UPDATE media SET described = (SELECT value ->> '$' FROM studio_settings WHERE key = 'models.vision') || '/1'
WHERE described <> '' AND EXISTS (SELECT 1 FROM studio_settings WHERE key = 'models.vision' AND value ->> '$' <> '');
CREATE INDEX media_captions ON media(described) WHERE kind <> 'audio' AND hidden = 0 AND deleted_at IS NULL;
