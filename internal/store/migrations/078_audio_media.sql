-- Media may be audio. Rebuilding media would drop the indexes and triggers on it, plugins' included,
-- so its kind CHECK is widened in place: SQLite's documented edit for a change that leaves the stored
-- rows as they are. The table made and dropped after it bumps the schema cookie, so every
-- connection reloads the schema.
PRAGMA writable_schema = ON;
UPDATE sqlite_schema SET sql = replace(sql, 'CHECK (kind IN (''image'', ''video''))', 'CHECK (kind IN (''image'', ''video'', ''audio''))')
WHERE type = 'table' AND name = 'media';
PRAGMA writable_schema = RESET;
CREATE TABLE schema_bump (x);
DROP TABLE schema_bump;
