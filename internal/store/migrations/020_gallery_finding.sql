ALTER TABLE media ADD COLUMN origin TEXT NOT NULL DEFAULT '' CHECK (origin IN ('', 'chat', 'dream'));
UPDATE media SET origin = 'dream' WHERE set_id LIKE 'dream:%';

-- Background description: `described` names the instructions a caption was written under, '' while none is.
-- `title_auto` marks a title the describer wrote, which a pass may rewrite.
ALTER TABLE media ADD COLUMN caption TEXT NOT NULL DEFAULT '';
ALTER TABLE media ADD COLUMN tags TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(tags) AND json_type(tags) = 'array');
ALTER TABLE media ADD COLUMN described TEXT NOT NULL DEFAULT '';
ALTER TABLE media ADD COLUMN title_auto INTEGER NOT NULL DEFAULT 0 CHECK (title_auto IN (0, 1));
CREATE INDEX media_undescribed ON media(id) WHERE described = '' AND hidden = 0 AND deleted_at IS NULL;

CREATE TABLE media_tags (
    media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    account_id INTEGER NOT NULL,
    tag TEXT NOT NULL,
    PRIMARY KEY (media_id, tag)
);
CREATE INDEX media_tags_account ON media_tags(account_id, tag);
CREATE TRIGGER media_tags_update AFTER UPDATE OF tags, account_id ON media BEGIN
    DELETE FROM media_tags WHERE media_id = new.id;
    INSERT OR IGNORE INTO media_tags SELECT new.id, new.account_id, value FROM json_each(new.tags) WHERE type = 'text';
END;

CREATE TABLE media_vectors (
    media_id INTEGER PRIMARY KEY REFERENCES media(id) ON DELETE CASCADE,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    model TEXT NOT NULL,
    vector BLOB NOT NULL
);
CREATE INDEX media_vectors_account ON media_vectors(account_id, model);
CREATE TRIGGER media_vectors_owner AFTER UPDATE OF account_id ON media BEGIN
    UPDATE media_vectors SET account_id = new.account_id WHERE media_id = new.id;
END;

CREATE TABLE gallery_retries (
    media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    task TEXT NOT NULL CHECK (task IN ('describe', 'embed')),
    attempts INTEGER NOT NULL,
    due INTEGER NOT NULL,
    PRIMARY KEY (media_id, task)
);

-- Active LoRA names, kept from the request parameters in every shape Radiance accepts.
CREATE TABLE media_loras (
    media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    account_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    PRIMARY KEY (media_id, name)
);
CREATE INDEX media_loras_account ON media_loras(account_id, name);
CREATE VIEW media_lora_names AS
WITH adapters AS (
    SELECT id, account_id, CASE WHEN json_type(params, '$.loras') IS NOT NULL THEN '$.loras' ELSE '$.lora' END AS path, params
    FROM media
), entries AS (
    SELECT a.id, a.account_id, json_type(a.params, a.path) AS parent, e.type, e.key, e.value
    FROM adapters a, json_each(a.params, a.path) e
    WHERE json_type(a.params, a.path) = 'array'
        OR (json_type(a.params, a.path) = 'object' AND json_type(a.params, a.path || '.name') IS NULL)
    UNION ALL
    SELECT a.id, a.account_id, '', json_type(a.params, a.path), NULL, json_extract(a.params, a.path)
    FROM adapters a
    WHERE json_type(a.params, a.path) = 'text'
        OR (json_type(a.params, a.path) = 'object' AND json_type(a.params, a.path || '.name') IS NOT NULL)
), named AS (
    SELECT id, account_id, CASE
        WHEN type = 'object' THEN value ->> 'name'
        WHEN type = 'text' AND value GLOB '*:[0-9.-]*' THEN substr(value, 1, instr(value, ':') - 1)
        WHEN type = 'text' THEN value
        WHEN parent = 'object' AND type IN ('integer', 'real') AND value <> 0 THEN key
    END AS name
    FROM entries
    WHERE type <> 'object' OR (coalesce(value ->> 'enabled', 1) <> 0
        AND coalesce(value ->> 'strength', value ->> 'weight', value ->> 'scale', 1) <> 0)
)
SELECT DISTINCT id AS media_id, account_id, trim(name) AS name FROM named WHERE trim(coalesce(name, '')) <> '';

INSERT INTO media_loras SELECT media_id, account_id, name FROM media_lora_names;
CREATE TRIGGER media_loras_insert AFTER INSERT ON media BEGIN
    INSERT OR IGNORE INTO media_loras SELECT media_id, account_id, name FROM media_lora_names WHERE media_id = new.id;
END;
CREATE TRIGGER media_loras_update AFTER UPDATE OF params, account_id ON media BEGIN
    DELETE FROM media_loras WHERE media_id = new.id;
    INSERT OR IGNORE INTO media_loras SELECT media_id, account_id, name FROM media_lora_names WHERE media_id = new.id;
END;

-- Search also reads what the image shows.
DROP TRIGGER media_search_insert;
DROP TRIGGER media_search_delete;
DROP TRIGGER media_search_update;
DROP TABLE media_search;
CREATE VIRTUAL TABLE media_search USING fts5(prompt, title, notes, caption, content='media', content_rowid='id');
INSERT INTO media_search(media_search) VALUES ('rebuild');
CREATE TRIGGER media_search_insert AFTER INSERT ON media BEGIN
    INSERT INTO media_search(rowid, prompt, title, notes, caption) VALUES (new.id, new.prompt, new.title, new.notes, new.caption);
END;
CREATE TRIGGER media_search_delete AFTER DELETE ON media BEGIN
    INSERT INTO media_search(media_search, rowid, prompt, title, notes, caption) VALUES ('delete', old.id, old.prompt, old.title, old.notes, old.caption);
END;
CREATE TRIGGER media_search_update AFTER UPDATE OF prompt, title, notes, caption ON media BEGIN
    INSERT INTO media_search(media_search, rowid, prompt, title, notes, caption) VALUES ('delete', old.id, old.prompt, old.title, old.notes, old.caption);
    INSERT INTO media_search(rowid, prompt, title, notes, caption) VALUES (new.id, new.prompt, new.title, new.notes, new.caption);
END;
