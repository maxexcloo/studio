-- migration: 001_library.sql
CREATE TABLE library_items (
    owner_id INTEGER NOT NULL,
    kind TEXT NOT NULL,
    id TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    data TEXT NOT NULL CHECK(json_valid(data)),
    uncensored INTEGER NOT NULL,
    version INTEGER NOT NULL CHECK(version > 0),
    PRIMARY KEY(owner_id,kind,id)
);
CREATE TABLE library_seeded (id INTEGER PRIMARY KEY CHECK(id=1));

CREATE TABLE library_proposals (
    id TEXT PRIMARY KEY,
    owner_id INTEGER NOT NULL REFERENCES accounts(id),
    entry TEXT NOT NULL CHECK(json_valid(entry)),
    status TEXT NOT NULL CHECK(status IN ('pending','accepted','declined')),
    version INTEGER NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE INDEX library_proposals_owner ON library_proposals(owner_id,status,created_at);
-- migration: 002_item_versions.sql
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
    PRIMARY KEY(owner_id,kind,id,version)
);

INSERT INTO library_item_versions
SELECT owner_id,kind,id,name,description,data,uncensored,version,
       CAST(unixepoch('subsec') * 1000 AS INTEGER)
FROM library_items;

CREATE TRIGGER library_record_insert AFTER INSERT ON library_items
BEGIN
    INSERT INTO library_item_versions VALUES(
        new.owner_id,new.kind,new.id,new.name,new.description,new.data,new.uncensored,new.version,
        CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;

CREATE TRIGGER library_record_update AFTER UPDATE OF version ON library_items
BEGIN
    INSERT INTO library_item_versions VALUES(
        new.owner_id,new.kind,new.id,new.name,new.description,new.data,new.uncensored,new.version,
        CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
-- migration: 003_lora_ratings.sql
CREATE TABLE library_lora_ratings (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    rating TEXT NOT NULL CHECK (rating IN ('like','dislike')),
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (account_id, name)
) WITHOUT ROWID;
-- migration: 004_model_kinds.sql
INSERT INTO model_capabilities(model,fallback_kind)
SELECT id,data->>'kind' FROM library_items WHERE owner_id=0 AND kind='models' AND data->>'kind'<>''
ON CONFLICT(model) DO UPDATE SET fallback_kind=excluded.fallback_kind;
-- migration: 005_model_families.sql
INSERT INTO model_capabilities(model,family)
SELECT id,data->>'family' FROM library_items WHERE owner_id=0 AND kind='models' AND data->>'family'<>''
ON CONFLICT(model) DO UPDATE SET family=excluded.family;
-- migration: 006_appearance_instruction.sql
-- Apply Appearance Preferences is a prompt writers' instruction, which an earlier seed listed as a guide.
UPDATE library_items SET kind = 'templates' WHERE owner_id = 0 AND kind = 'guides' AND id = 'appearance-preferences';
UPDATE library_item_versions SET kind = 'templates' WHERE owner_id = 0 AND kind = 'guides' AND id = 'appearance-preferences';
-- migration: 007_civitai_lora_keys.sql
-- Civitai LoRA imports were keyed civitai:<model> or civitai:version:<version>; they take the
-- adapter name their install produces: the version's primary model file without .safetensors.
CREATE TEMP TABLE civitai_lora_keys AS
SELECT i.id AS old_id, v.value->>'id' AS version_id, i.data->'civitai'->>'id' AS model_id,
    (SELECT CASE WHEN f.value->>'name' LIKE '%.safetensors' THEN substr(f.value->>'name', 1, length(f.value->>'name') - 12)
        ELSE f.value->>'name' END
     FROM json_each(v.value->'files') f WHERE f.value->>'type'='Model'
     ORDER BY f.value->>'primary' DESC, f.key LIMIT 1) AS new_id
FROM library_items i, json_each(i.data->'civitai'->'modelVersions') v
WHERE i.owner_id=0 AND i.kind='loras' AND i.id LIKE 'civitai:%'
    AND (v.value->>'id'=i.data->>'versionId' OR (coalesce(i.data->>'versionId', 0)=0 AND v.key=0));

DELETE FROM civitai_lora_keys WHERE coalesce(new_id, '')='';

-- A LoRA already recorded under its adapter name, or imported twice, keeps one record, which
-- takes the Civitai IDs it lacks so its updates can be checked.
UPDATE library_items SET version=version+1,
    data=(SELECT json_set(library_items.data, '$.modelId', k.model_id, '$.versionId', k.version_id)
        FROM civitai_lora_keys k WHERE k.new_id=library_items.id ORDER BY k.old_id LIMIT 1)
WHERE owner_id=0 AND kind='loras' AND data->>'modelId' IS NULL AND id IN (SELECT new_id FROM civitai_lora_keys);
DELETE FROM library_items WHERE owner_id=0 AND kind='loras' AND id IN (
    SELECT old_id FROM civitai_lora_keys k
    WHERE EXISTS (SELECT 1 FROM library_items i WHERE i.owner_id=0 AND i.kind='loras' AND i.id=k.new_id)
        OR EXISTS (SELECT 1 FROM civitai_lora_keys o WHERE o.new_id=k.new_id AND o.old_id<k.old_id));
DELETE FROM civitai_lora_keys WHERE old_id NOT IN (SELECT id FROM library_items WHERE owner_id=0 AND kind='loras');

UPDATE OR REPLACE library_item_versions SET id=(SELECT new_id FROM civitai_lora_keys WHERE old_id=id)
WHERE owner_id=0 AND kind='loras' AND id IN (SELECT old_id FROM civitai_lora_keys);

UPDATE library_items SET version=version+1,
    id=(SELECT new_id FROM civitai_lora_keys WHERE old_id=id),
    data=(SELECT json_set(data, '$.modelId', model_id, '$.versionId', version_id) FROM civitai_lora_keys WHERE old_id=id)
WHERE owner_id=0 AND kind='loras' AND id IN (SELECT old_id FROM civitai_lora_keys);

DROP TABLE civitai_lora_keys;
-- migration: 008_lora_updates.sql
CREATE TABLE library_lora_updates (
    id TEXT PRIMARY KEY,
    version_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    checked_at INTEGER NOT NULL
) WITHOUT ROWID;
-- migration: 009_unused_instruction_seeds.sql
-- No writer read these seeds; the writers' built-ins are listed instead. Edited ones stay.
DELETE FROM library_item_versions WHERE owner_id = 0 AND version = 1
    AND (kind = 'templates' AND id IN ('appearance-preferences', 'suggestion-context', 'suggestion-specifics')
        OR kind = 'styles' AND id = 'apply-requested-change')
    AND EXISTS (SELECT 1 FROM library_items i WHERE i.owner_id = 0 AND i.kind = library_item_versions.kind
        AND i.id = library_item_versions.id AND i.version = 1);
DELETE FROM library_items WHERE owner_id = 0 AND version = 1
    AND (kind = 'templates' AND id IN ('appearance-preferences', 'suggestion-context', 'suggestion-specifics')
        OR kind = 'styles' AND id = 'apply-requested-change');
-- migration: 010_drop_instructions.sql
DELETE FROM library_items WHERE kind IN ('instructions', 'templates') OR id LIKE 'legacy:instruction:%';
DELETE FROM library_item_versions WHERE kind IN ('instructions', 'templates') OR id LIKE 'legacy:instruction:%';
DELETE FROM library_proposals WHERE json_extract(entry, '$.kind') IN ('instructions', 'templates')
    OR json_extract(entry, '$.id') LIKE 'legacy:instruction:%';
-- migration: 011_drop_legacy_models.sql
-- The previous app's model profiles, imported as custom:<profile>, name no model Radiance serves.
CREATE TEMP TABLE legacy_models AS
SELECT DISTINCT id FROM library_items WHERE kind='models' AND id='custom:' || (data->>'legacyProfile');

DELETE FROM library_item_versions WHERE kind='models' AND id IN (SELECT id FROM legacy_models);
DELETE FROM library_items WHERE kind='models' AND id IN (SELECT id FROM legacy_models);
DELETE FROM model_capabilities WHERE card IS NULL AND model IN (SELECT id FROM legacy_models);
DELETE FROM restricted_models WHERE model IN (SELECT id FROM legacy_models);
UPDATE account_groups SET models=(SELECT json_group_array(value) FROM json_each(account_groups.models)
    WHERE value NOT IN (SELECT id FROM legacy_models))
WHERE EXISTS (SELECT 1 FROM json_each(account_groups.models) WHERE value IN (SELECT id FROM legacy_models));

DROP TABLE legacy_models;
-- migration: 012_drop_model_kinds.sql
-- Radiance's cold cards carry their capabilities, so a model entry's kind no longer stands in for them.
ALTER TABLE model_capabilities DROP COLUMN fallback_kind;
-- migration: 013_version_saver.sql
-- The account that saved each version (save sets it); NULL for Studio's own saves and older ones.
ALTER TABLE library_item_versions ADD COLUMN saved_by INTEGER;

DROP TRIGGER library_record_insert;
CREATE TRIGGER library_record_insert AFTER INSERT ON library_items
BEGIN
    INSERT INTO library_item_versions(owner_id,kind,id,name,description,data,uncensored,version,saved_at) VALUES(
        new.owner_id,new.kind,new.id,new.name,new.description,new.data,new.uncensored,new.version,
        CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;

DROP TRIGGER library_record_update;
CREATE TRIGGER library_record_update AFTER UPDATE OF version ON library_items
BEGIN
    INSERT INTO library_item_versions(owner_id,kind,id,name,description,data,uncensored,version,saved_at) VALUES(
        new.owner_id,new.kind,new.id,new.name,new.description,new.data,new.uncensored,new.version,
        CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
-- migration: 014_prompt_phrases.sql
-- Seeded the Build chip's phrases and packs, which Studio no longer has (027 removes them).
SELECT 1;
-- migration: 015_constraints.sql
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
-- migration: 016_record_columns.sql
-- Fields queries filter or join on, read from the record so each value is stored once.
ALTER TABLE library_items ADD COLUMN family TEXT GENERATED ALWAYS AS (data->>'family') VIRTUAL;
ALTER TABLE library_items ADD COLUMN model_id INTEGER GENERATED ALWAYS AS (data->>'modelId') VIRTUAL;
ALTER TABLE library_items ADD COLUMN version_id INTEGER GENERATED ALWAYS AS (data->>'versionId') VIRTUAL;
ALTER TABLE library_items ADD COLUMN guide TEXT GENERATED ALWAYS AS (data->>'guide') VIRTUAL;
ALTER TABLE library_items ADD COLUMN model TEXT GENERATED ALWAYS AS (data->>'model') VIRTUAL;
ALTER TABLE library_items ADD COLUMN task TEXT GENERATED ALWAYS AS (data->>'task') VIRTUAL;
ALTER TABLE library_proposals ADD COLUMN uncensored INTEGER GENERATED ALWAYS AS (coalesce(entry->>'uncensored', 0)) VIRTUAL;
-- migration: 017_star_hide_loras.sql
ALTER TABLE library_lora_ratings RENAME TO old_lora_ratings;
CREATE TABLE library_lora_ratings (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    rating TEXT NOT NULL CHECK (rating IN ('star','hide')),
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (account_id, name)
) WITHOUT ROWID;
INSERT INTO library_lora_ratings SELECT account_id, name, CASE rating WHEN 'like' THEN 'star' ELSE 'hide' END, updated_at FROM old_lora_ratings;
DROP TABLE old_lora_ratings;
-- migration: 018_drop_model_counts.sql
-- A request's image count comes from Settings › Defaults, not the model's record.
UPDATE library_items SET data = json_remove(data, '$.defaults.n') WHERE kind = 'models' AND data -> '$.defaults.n' IS NOT NULL;
UPDATE library_item_versions SET data = json_remove(data, '$.defaults.n') WHERE kind = 'models' AND data -> '$.defaults.n' IS NOT NULL;
UPDATE library_proposals SET entry = json_remove(entry, '$.data.defaults.n') WHERE entry -> '$.data.defaults.n' IS NOT NULL;
-- migration: 019_drop_model_families.sql
-- A model's family comes from its Radiance card, not its Library record.
UPDATE library_items SET data = json_remove(data, '$.family') WHERE kind = 'models' AND data -> '$.family' IS NOT NULL;
UPDATE library_item_versions SET data = json_remove(data, '$.family') WHERE kind = 'models' AND data -> '$.family' IS NOT NULL;
UPDATE library_proposals SET entry = json_remove(entry, '$.data.family') WHERE entry ->> '$.kind' = 'models' AND entry -> '$.data.family' IS NOT NULL;
UPDATE model_capabilities SET family = NULL;
-- migration: 020_drop_model_family_column.sql
-- A model's family comes from its Radiance card, so Studio's core keeps only the cards it saw.
DELETE FROM model_capabilities WHERE card IS NULL;
ALTER TABLE model_capabilities DROP COLUMN family;
-- migration: 021_open_guides.sql
-- Guides serve every account, and a binding whose guide is gone binds nothing.
UPDATE library_items SET uncensored=0 WHERE owner_id=0 AND kind IN ('guides','guide-bindings');
DELETE FROM library_items WHERE owner_id=0 AND kind='guide-bindings' AND NOT EXISTS (
	SELECT 1 FROM library_items g WHERE g.owner_id=0 AND g.kind='guides' AND g.id=library_items.guide);
-- migration: 022_drop_proposals.sql
-- Library drafts had no producer, so the feature went.
DROP TABLE library_proposals;
-- migration: 023_seed_styles.sql
-- The wording each built-in template was last seeded with (seedStyles), so a record nobody edited
-- follows a newer built-in. The previous app's copies of templates go, except the uncensored-only
-- ones, which have no built-in.
CREATE TABLE library_style_seeds (id TEXT PRIMARY KEY, entry TEXT NOT NULL CHECK(json_valid(entry)));
DELETE FROM library_item_versions WHERE owner_id=0 AND kind='styles' AND id LIKE 'legacy:%'
	AND id NOT IN (SELECT id FROM library_items WHERE owner_id=0 AND kind='styles' AND uncensored=1);
DELETE FROM library_items WHERE owner_id=0 AND kind='styles' AND id LIKE 'legacy:%' AND uncensored=0;
-- migration: 024_guides_by_family.sql
-- A guide is filed under the key it serves (radiance.Kin): a Radiance card's family, the cloud
-- models' family, or a model's own ID, so bindings go. The previous app's guides move to their keys.
WITH moves(old, new) AS (VALUES ('legacy:krea2', 'krea2'), ('legacy:ltx-2-5', 'ltx2'), ('legacy:minimax-h3', 'minimax_h3'),
	('legacy:moss-image', 'moss_image'), ('legacy:qwen-image-21', 'qwen_image_21'), ('legacy:grok', 'grok-imagine'))
UPDATE library_items SET id=(SELECT new FROM moves WHERE old=library_items.id)
WHERE owner_id=0 AND kind='guides' AND id IN (SELECT old FROM moves)
	AND NOT EXISTS (SELECT 1 FROM library_items t WHERE t.owner_id=0 AND t.kind='guides' AND t.id=(SELECT new FROM moves WHERE old=library_items.id));
WITH moves(old, new) AS (VALUES ('legacy:krea2', 'krea2'), ('legacy:ltx-2-5', 'ltx2'), ('legacy:minimax-h3', 'minimax_h3'),
	('legacy:moss-image', 'moss_image'), ('legacy:qwen-image-21', 'qwen_image_21'), ('legacy:grok', 'grok-imagine'))
UPDATE library_item_versions SET id=(SELECT new FROM moves WHERE old=library_item_versions.id)
WHERE owner_id=0 AND kind='guides' AND id IN (SELECT old FROM moves)
	AND NOT EXISTS (SELECT 1 FROM library_item_versions t WHERE t.owner_id=0 AND t.kind='guides' AND t.id=(SELECT new FROM moves WHERE old=library_item_versions.id));
DELETE FROM library_item_versions WHERE owner_id=0 AND kind='guide-bindings';
DELETE FROM library_items WHERE owner_id=0 AND kind='guide-bindings';
-- migration: 025_rewrite_phrases.sql
-- Rewrote the Build chip's phrases and packs, which Studio no longer has (027 removes them).
SELECT 1;
-- migration: 026_legacy_profile_aliases.sql
-- A model record's legacyProfile is the profile id the old apps stored on media; it becomes one of
-- the record's aliases, which name media by former spellings.
UPDATE library_items SET data=json_remove(json_set(data,'$.aliases',json_array(data->>'$.legacyProfile')),'$.legacyProfile')
WHERE kind='models' AND json_type(data,'$.legacyProfile')='text';
-- migration: 027_drop_phrases.sql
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
-- migration: 028_drop_people.sql
-- Saved people went with @mentions.
DELETE FROM library_item_versions WHERE kind = 'people';
DELETE FROM library_items WHERE kind = 'people';
DROP TRIGGER library_record_insert;
DROP TRIGGER library_record_update;
CREATE TABLE library_items_new (
    owner_id INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN
        ('models', 'styles', 'guides', 'guide-bindings', 'shared-presets', 'loras', 'profiles', 'presets')),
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
-- migration: 029_drop_presets.sql
-- Presets, the person's and the shared ones, went from Studio.
DELETE FROM library_item_versions WHERE kind IN ('presets', 'shared-presets');
DELETE FROM library_items WHERE kind IN ('presets', 'shared-presets');
DROP TRIGGER library_record_insert;
DROP TRIGGER library_record_update;
CREATE TABLE library_items_new (
    owner_id INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN
        ('models', 'styles', 'guides', 'guide-bindings', 'loras', 'profiles')),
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
-- migration: 030_tidy_improve.sql
-- Improve keeps eight built-ins: Concise and One Prompt fold into Tidy, Unexpected into Creative,
-- Text & Signage into Fix Issues and Candid into Photographic. The previous app's two
-- uncensored-only Improve templates become one, Uncensored, copied from its record.
DELETE FROM library_item_versions WHERE owner_id=0 AND kind='styles' AND id IN
    ('improve:concise', 'improve:structure', 'improve:unexpected', 'improve:lettering', 'improve:candid', 'legacy:improve:nude');
DELETE FROM library_items WHERE owner_id=0 AND kind='styles' AND id IN
    ('improve:concise', 'improve:structure', 'improve:unexpected', 'improve:lettering', 'improve:candid', 'legacy:improve:nude');
DELETE FROM library_style_seeds WHERE id IN
    ('improve:concise', 'improve:structure', 'improve:unexpected', 'improve:lettering', 'improve:candid');
INSERT INTO library_items(owner_id, kind, id, name, description, data, uncensored, version)
SELECT 0, 'styles', 'improve:uncensored', 'Uncensored', description, data, 1, 1
FROM library_items WHERE owner_id=0 AND kind='styles' AND id='legacy:improve:uncensored';
DELETE FROM library_item_versions WHERE owner_id=0 AND kind='styles' AND id='legacy:improve:uncensored';
DELETE FROM library_items WHERE owner_id=0 AND kind='styles' AND id='legacy:improve:uncensored';
-- migration: 031_drop_lora_hidden.sql
UPDATE library_items SET data = json_remove(data, '$.hidden') WHERE kind = 'loras' AND data ->> '$.hidden' IS NOT NULL;
-- migration: 032_rethink_templates.sql
-- Remap account preferences and pending jobs pointing to retired unedited Improve Prompt
-- built-ins to Enhance; any retired template a user customised stays intact.
-- Unedited retired built-in records themselves are cleaned up by seedTemplates using
-- library_style_seeds.
UPDATE account_preferences SET value = json_set(value, '$.enhance', 'improve:enhance')
WHERE value->>'$.enhance' IN ('improve:photographic', 'improve:portrait', 'improve:cinematic', 'improve:illustration')
  AND NOT EXISTS (
    SELECT 1 FROM library_item_versions v
    WHERE v.owner_id=0 AND v.kind='styles' AND v.id=account_preferences.value->>'$.enhance' AND v.saved_by IS NOT NULL
  );

UPDATE jobs SET enhance = 'improve:enhance'
WHERE status IN ('queued', 'failed')
  AND enhance IN ('improve:photographic', 'improve:portrait', 'improve:cinematic', 'improve:illustration')
  AND NOT EXISTS (
    SELECT 1 FROM library_item_versions v
    WHERE v.owner_id=0 AND v.kind='styles' AND v.id=jobs.enhance AND v.saved_by IS NOT NULL
  );
-- migration: 033_drop_profiles.sql
-- Legacy profiles went from Studio; models live in the models collection.
DELETE FROM library_item_versions WHERE kind = 'profiles';
DELETE FROM library_items WHERE kind = 'profiles';
DROP TRIGGER library_record_insert;
DROP TRIGGER library_record_update;
CREATE TABLE library_items_new (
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
-- migration: 034_normalised.sql
-- The catalogue fingerprint stored references were last normalised against.
CREATE TABLE library_normalised (id INTEGER PRIMARY KEY CHECK (id = 1), fingerprint TEXT NOT NULL);
-- migration: 035_model_flag.sql
-- A model's Uncensored flag is its Library record's, which restricted_models mirrors for Studio's
-- core. Settings › Admin › Models wrote only the table, so each side takes what the other held.
INSERT OR IGNORE INTO restricted_models
SELECT id FROM library_items WHERE owner_id=0 AND kind='models' AND uncensored=1;
UPDATE library_items SET uncensored=1
WHERE owner_id=0 AND kind='models' AND uncensored=0 AND id IN (SELECT model FROM restricted_models);
-- migration: 036_cloud_fallback.sql
-- The cloud plugin's two local fallback settings become each cloud model's own Local Fallback, on
-- the Library record of every cloud model that has run here. A record made here is named by its
-- ID, which reads as the cloud's own name for the model until someone gives it one.
INSERT INTO library_items(owner_id,kind,id,name,description,data,uncensored,version)
SELECT 0, 'models', used.model, used.model, '', json_object('kind', setting.kind, 'fallback', setting.value ->> '$'), 0, 1
FROM (SELECT 'image' AS kind, value FROM studio_settings WHERE key='plugins.cloud.fallback.image'
      UNION ALL
      SELECT 'video', value FROM studio_settings WHERE key='plugins.cloud.fallback.video') setting
JOIN (SELECT model FROM media UNION SELECT model FROM jobs) used
  ON used.model = 'grok-imagine-' || setting.kind OR used.model LIKE 'grok-imagine-' || setting.kind || '-%'
WHERE true
ON CONFLICT(owner_id,kind,id) DO UPDATE SET data=json_set(data, '$.fallback', excluded.data ->> '$.fallback'), version=version+1;

DELETE FROM studio_settings WHERE key IN ('plugins.cloud.fallback.image', 'plugins.cloud.fallback.video');
-- migration: 037_joined_cloud_records.sql
-- 036 also made a record for each joined pair of models a comparison's media holds, which names
-- no model. Those records, still named by their ID, go.
DELETE FROM library_items WHERE owner_id=0 AND kind='models' AND id LIKE 'grok-imagine-%' AND id LIKE '%, %' AND name=id;
-- migration: 038_reviewed.sql
-- A record is Reviewed once an administrator marks it; what is there already starts Reviewed.
ALTER TABLE library_items ADD COLUMN reviewed_at INTEGER;
ALTER TABLE library_items ADD COLUMN reviewed_by INTEGER;
UPDATE library_items SET reviewed_at = CAST(unixepoch('subsec') * 1000 AS INTEGER) WHERE kind <> 'guide-bindings';
-- migration: 039_reviewed_version.sql
-- The version an administrator reviewed: one saved since without review is Changed.
ALTER TABLE library_items ADD COLUMN reviewed_version INTEGER;
UPDATE library_items SET reviewed_version = version WHERE reviewed_at IS NOT NULL;
-- migration: 040_improve_add_ons.sql
-- Fix Issues and Uncensored stop being Enhance levels and become add-ons, edited or not.
UPDATE library_items SET data = json_set(data, '$.modifier', json('true'))
WHERE owner_id = 0 AND kind = 'styles' AND id IN ('improve:fix', 'improve:uncensored');
