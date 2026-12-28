-- The code of a failure the app acts on. Earlier failures that quoted a server show Studio's words alone.
ALTER TABLE jobs ADD COLUMN error_code TEXT NOT NULL DEFAULT '';

UPDATE jobs SET error_detail = iif(error_detail = '', error, error_detail), error = CASE
    WHEN error LIKE 'The provider refused this: %' THEN 'The cloud provider refused this request — check its settings'
    WHEN error LIKE 'cloud video %' THEN 'The cloud provider could not finish this video'
    WHEN error LIKE 'Radiance returned HTTP %' OR error LIKE 'The generator could not complete this run: %'
        THEN 'The generator returned an error — try again or switch models'
    WHEN error LIKE 'There is no such model: %' THEN 'That model isn''t available right now — try another model'
    ELSE error END
WHERE status = 'failed';
