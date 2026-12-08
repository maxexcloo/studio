-- Dream no longer shows or counts the previous app's imported history.
DROP VIEW dream_legacy_history;
DELETE FROM legacy_import_records WHERE kind IN ('dream', 'dream-item');
