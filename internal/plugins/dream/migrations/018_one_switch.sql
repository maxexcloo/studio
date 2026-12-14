-- Pause is Dream's only switch: an account that had turned Dream off is paused instead.
UPDATE dream_accounts SET paused=1, status='paused' WHERE json_extract(settings,'$.enabled') = 0;
UPDATE dream_accounts SET settings=json_remove(settings,'$.enabled');
