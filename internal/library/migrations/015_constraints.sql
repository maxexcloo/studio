-- Items are of a known kind, a version's saver and a proposal's owner are accounts, and removing an
-- account removes its proposals. Items of a kind the Library no longer serves are dropped.
DROP TRIGGER library_record_insert;
DROP TRIGGER library_record_update;
CREATE TABLE library_items_new (
    owner_id INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN
        ('models', 'styles', 'guides', 'guide-bindings', 'shared-presets', 'loras', 'profiles', 'presets', 'people', 'phrases', 'packs')),
    id TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    data TEXT NOT NULL CHECK(json_valid(data)),
    uncensored INTEGER NOT NULL,
    version INTEGER NOT NULL CHECK(version > 0),
    PRIMARY KEY(owner_id,kind,id)
);
INSERT INTO library_items_new SELECT owner_id, kind, id, name, description, data, uncensored, version FROM library_items
WHERE kind IN ('models', 'styles', 'guides', 'guide-bindings', 'shared-presets', 'loras', 'profiles', 'presets', 'people', 'phrases', 'packs');
DROP TABLE library_items;
ALTER TABLE library_items_new RENAME TO library_items;
CREATE TABLE library_item_versions_new (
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
INSERT INTO library_item_versions_new
SELECT owner_id, kind, id, name, description, data, uncensored, version, saved_at,
    CASE WHEN saved_by IN (SELECT id FROM accounts) THEN saved_by END
FROM library_item_versions;
DROP TABLE library_item_versions;
ALTER TABLE library_item_versions_new RENAME TO library_item_versions;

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

CREATE TABLE library_proposals_new (
    id TEXT PRIMARY KEY,
    owner_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    entry TEXT NOT NULL CHECK(json_valid(entry)),
    status TEXT NOT NULL CHECK(status IN ('pending','accepted','declined')),
    version INTEGER NOT NULL,
    created_at INTEGER NOT NULL
);
INSERT INTO library_proposals_new SELECT id, owner_id, entry, status, version, created_at FROM library_proposals
WHERE owner_id IN (SELECT id FROM accounts);
DROP TABLE library_proposals;
ALTER TABLE library_proposals_new RENAME TO library_proposals;
CREATE INDEX library_proposals_owner ON library_proposals(owner_id,status,created_at);
