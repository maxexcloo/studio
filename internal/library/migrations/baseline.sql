CREATE TABLE library_seeded (id INTEGER PRIMARY KEY CHECK(id=1));

CREATE TABLE library_lora_updates (
    id TEXT PRIMARY KEY,
    version_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    checked_at INTEGER NOT NULL
) WITHOUT ROWID;

CREATE TABLE library_item_versions (
    owner_id INTEGER NOT NULL,
    kind TEXT NOT NULL,
    id TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    data TEXT NOT NULL CHECK(json_valid(data)),
    uncensored INTEGER NOT NULL,
    version INTEGER NOT NULL,
    saved_at INTEGER NOT NULL,
    saved_by INTEGER REFERENCES accounts(id) ON DELETE SET NULL,
    PRIMARY KEY(owner_id,kind,id,version)
);

CREATE TABLE library_lora_ratings (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    rating TEXT NOT NULL CHECK (rating IN ('star','hide')),
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (account_id, name)
) WITHOUT ROWID;

CREATE TABLE library_style_seeds (id TEXT PRIMARY KEY, entry TEXT NOT NULL CHECK(json_valid(entry)));

CREATE TABLE library_items (
    owner_id INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN
        ('models', 'styles', 'guides', 'guide-bindings', 'loras')),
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
    reviewed_at INTEGER,
    reviewed_by INTEGER,
    reviewed_version INTEGER,
    PRIMARY KEY(owner_id,kind,id)
);

CREATE TABLE library_normalised (id INTEGER PRIMARY KEY CHECK (id = 1), fingerprint TEXT NOT NULL);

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

-- A model's kind and family come from its Library record, not the core table's columns.
DELETE FROM model_capabilities WHERE card IS NULL;
ALTER TABLE model_capabilities DROP COLUMN fallback_kind;
ALTER TABLE model_capabilities DROP COLUMN family;
