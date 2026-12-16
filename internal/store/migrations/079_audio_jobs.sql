-- A job may make audio. The jobs kind CHECK is widened in place, as 078 widened media's, so the
-- table keeps its indexes and triggers.
PRAGMA writable_schema = ON;
UPDATE sqlite_schema SET sql = replace(sql, 'CHECK (kind IN (''image'', ''video'', ''upscale''))', 'CHECK (kind IN (''image'', ''video'', ''upscale'', ''audio''))')
WHERE type = 'table' AND name = 'jobs';
PRAGMA writable_schema = RESET;
CREATE TABLE schema_bump (x);
DROP TABLE schema_bump;
