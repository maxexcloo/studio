-- Why a text request's model was chosen, and on a call's first request how many more the call took.
-- Requests from before have neither, nor does anything but text.
ALTER TABLE model_samples ADD COLUMN reason TEXT NOT NULL DEFAULT '';
ALTER TABLE model_samples ADD COLUMN retries INTEGER;
-- Nothing has set it since a failed Enhance fails its job.
ALTER TABLE jobs DROP COLUMN enhance_skipped;
