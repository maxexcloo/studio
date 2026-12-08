-- Taste no longer learns from the previous app's imported history.
DROP TRIGGER taste_dirty_history_insert;
DROP TRIGGER taste_dirty_history_update;
DELETE FROM taste_dirty WHERE media_id = 0;
DELETE FROM legacy_import_records WHERE kind = 'taste';
