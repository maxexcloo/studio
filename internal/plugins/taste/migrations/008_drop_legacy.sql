-- Taste no longer learns from the previous app's imported history.
DELETE FROM taste_dirty WHERE media_id = 0;
