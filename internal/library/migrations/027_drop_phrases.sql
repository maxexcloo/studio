-- The composer's Build was the only reader of phrases and packs, so they go with it.
DELETE FROM library_item_versions WHERE kind IN ('phrases', 'packs');
DELETE FROM library_items WHERE kind IN ('phrases', 'packs');
DROP TRIGGER library_record_insert;
DROP TRIGGER library_record_update;
CREATE TABLE library_items_new (
    owner_id INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN
        ('models', 'styles', 'guides', 'guide-bindings', 'shared-presets', 'loras', 'profiles', 'presets', 'people')),
    id TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    data TEXT NOT NULL CHECK(json_valid(data)),
    uncensored INTEGER NOT NULL,
    version INTEGER NOT NULL CHECK(version > 0),
    family TEXT GENERATED ALWAYS AS (data->>'family') VIRTUAL,
    model_id INTEGER GENERATED ALWAYS AS (data->>'modelId') VIRTUAL,
    version_id INTEGER GENERATED ALWAYS AS (data->>'versionId') VIRTUAL,
    guide TEXT GENERATED ALWAYS AS (data->>'guide') VIRTUAL,
    model TEXT GENERATED ALWAYS AS (data->>'model') VIRTUAL,
    task TEXT GENERATED ALWAYS AS (data->>'task') VIRTUAL,
    PRIMARY KEY(owner_id,kind,id)
);
INSERT INTO library_items_new(owner_id, kind, id, name, description, data, uncensored, version)
SELECT owner_id, kind, id, name, description, data, uncensored, version FROM library_items;
DROP TABLE library_items;
ALTER TABLE library_items_new RENAME TO library_items;
CREATE TRIGGER library_record_insert AFTER INSERT ON library_items
BEGIN
    INSERT INTO library_item_versions(owner_id,kind,id,name,description,data,uncensored,version,saved_at) VALUES(
        new.owner_id,new.kind,new.id,new.name,new.description,new.data,new.uncensored,new.version,
        CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
CREATE TRIGGER library_record_update AFTER UPDATE OF version ON library_items
BEGIN
    INSERT INTO library_item_versions(owner_id,kind,id,name,description,data,uncensored,version,saved_at) VALUES(
        new.owner_id,new.kind,new.id,new.name,new.description,new.data,new.uncensored,new.version,
        CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
