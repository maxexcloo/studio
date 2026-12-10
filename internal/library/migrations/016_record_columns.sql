-- Fields queries filter or join on, read from the record so each value is stored once.
ALTER TABLE library_items ADD COLUMN family TEXT GENERATED ALWAYS AS (data->>'family') VIRTUAL;
ALTER TABLE library_items ADD COLUMN model_id INTEGER GENERATED ALWAYS AS (data->>'modelId') VIRTUAL;
ALTER TABLE library_items ADD COLUMN version_id INTEGER GENERATED ALWAYS AS (data->>'versionId') VIRTUAL;
ALTER TABLE library_items ADD COLUMN guide TEXT GENERATED ALWAYS AS (data->>'guide') VIRTUAL;
ALTER TABLE library_items ADD COLUMN model TEXT GENERATED ALWAYS AS (data->>'model') VIRTUAL;
ALTER TABLE library_items ADD COLUMN task TEXT GENERATED ALWAYS AS (data->>'task') VIRTUAL;
ALTER TABLE library_proposals ADD COLUMN uncensored INTEGER GENERATED ALWAYS AS (coalesce(entry->>'uncensored', 0)) VIRTUAL;
