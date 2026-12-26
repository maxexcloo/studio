-- migration: 001_initial.sql
CREATE TABLE accounts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    subject TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL
);

CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_expiry ON sessions (expires_at);

CREATE TABLE media (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('image', 'video')),
    path TEXT NOT NULL,
    width INTEGER NOT NULL,
    height INTEGER NOT NULL,
    duration REAL NOT NULL,
    mime TEXT NOT NULL,
    prompt TEXT NOT NULL,
    model TEXT NOT NULL,
    params TEXT NOT NULL CHECK (json_valid(params)),
    parent_id INTEGER REFERENCES media(id) ON DELETE SET NULL,
    set_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    deleted_at INTEGER
);
CREATE INDEX media_account_id ON media (account_id, id DESC);
CREATE INDEX media_trash ON media (deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX media_path ON media (path);

CREATE TABLE jobs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    model TEXT NOT NULL,
    request TEXT NOT NULL CHECK (json_valid(request)),
    parent_id INTEGER REFERENCES media(id) ON DELETE SET NULL,
    status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'cancelling', 'done', 'failed', 'cancelled')),
    progress INTEGER NOT NULL DEFAULT 0,
    error TEXT NOT NULL DEFAULT '',
    radiance_id TEXT NOT NULL DEFAULT '',
    result_ids TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(result_ids)),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX jobs_account_id ON jobs (account_id, id DESC);

CREATE TABLE plugin_migrations (
    plugin TEXT PRIMARY KEY,
    version INTEGER NOT NULL
);

CREATE TABLE media_garbage (
    path TEXT PRIMARY KEY
);
-- migration: 002_gallery.sql
ALTER TABLE media ADD COLUMN title TEXT NOT NULL DEFAULT '';
ALTER TABLE media ADD COLUMN notes TEXT NOT NULL DEFAULT '';
ALTER TABLE media ADD COLUMN verdict TEXT NOT NULL DEFAULT 'neutral' CHECK (verdict IN ('like','dislike','neutral'));

CREATE INDEX media_gallery ON media (account_id, (deleted_at IS NOT NULL), created_at, id);
CREATE INDEX media_set ON media (account_id, set_id, kind, deleted_at);
CREATE INDEX media_parent ON media (account_id, parent_id);

CREATE VIRTUAL TABLE media_search USING fts5(prompt, title, notes, content='media', content_rowid='id');
INSERT INTO media_search(media_search) VALUES ('rebuild');
CREATE TRIGGER media_search_insert AFTER INSERT ON media BEGIN
    INSERT INTO media_search(rowid,prompt,title,notes) VALUES (new.id,new.prompt,new.title,new.notes);
END;
CREATE TRIGGER media_search_delete AFTER DELETE ON media BEGIN
    INSERT INTO media_search(media_search,rowid,prompt,title,notes) VALUES ('delete',old.id,old.prompt,old.title,old.notes);
END;
CREATE TRIGGER media_search_update AFTER UPDATE OF prompt,title,notes ON media BEGIN
    INSERT INTO media_search(media_search,rowid,prompt,title,notes) VALUES ('delete',old.id,old.prompt,old.title,old.notes);
    INSERT INTO media_search(rowid,prompt,title,notes) VALUES (new.id,new.prompt,new.title,new.notes);
END;

CREATE TABLE media_verdicts (
    id INTEGER PRIMARY KEY,
    media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    previous TEXT NOT NULL
);
CREATE INDEX media_verdicts_item ON media_verdicts(media_id,id DESC);

CREATE TABLE gallery_views (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    name TEXT NOT NULL,
    filters TEXT NOT NULL CHECK (json_valid(filters)),
    PRIMARY KEY(account_id,id)
);

CREATE TABLE media_shares (
    id TEXT PRIMARY KEY,
    token_hash TEXT NOT NULL UNIQUE,
    media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL
);
CREATE INDEX media_shares_item ON media_shares(media_id);
-- migration: 003_accounts.sql
CREATE TABLE account_groups (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    models TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(models)),
    all_models INTEGER NOT NULL DEFAULT 0,
    features TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(features))
);
INSERT INTO account_groups(id,name,all_models,features)
VALUES ('user','User',1,'{"characters":true,"dream":true,"promptAssistant":true}');

CREATE TABLE account_defaults (
    id INTEGER PRIMARY KEY CHECK (id=1),
    group_id TEXT NOT NULL REFERENCES account_groups(id)
);
INSERT INTO account_defaults VALUES (1,'user');

ALTER TABLE accounts ADD COLUMN role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('administrator','user'));
ALTER TABLE accounts ADD COLUMN group_id TEXT REFERENCES account_groups(id);
ALTER TABLE accounts ADD COLUMN disabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE accounts ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0;
ALTER TABLE accounts ADD COLUMN feature_off TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(feature_off));
UPDATE accounts SET role='administrator' WHERE subject='local';
UPDATE accounts SET group_id='user' WHERE role='user';
CREATE INDEX accounts_group ON accounts(group_id);

CREATE TABLE restricted_models (
    model TEXT PRIMARY KEY
);
-- migration: 004_legacy_import.sql
ALTER TABLE accounts ADD COLUMN legacy_id TEXT;
CREATE UNIQUE INDEX accounts_legacy ON accounts(legacy_id);
ALTER TABLE media ADD COLUMN legacy_key TEXT;
CREATE UNIQUE INDEX media_legacy ON media(legacy_key);

CREATE TABLE legacy_import_records (
    source_key TEXT PRIMARY KEY,
    account_id INTEGER REFERENCES accounts(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    value TEXT NOT NULL CHECK (json_valid(value))
);
CREATE INDEX legacy_records_account ON legacy_import_records(account_id,kind);
-- migration: 005_media_ingests.sql
CREATE TABLE media_ingests (
    source_key TEXT PRIMARY KEY,
    media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE
);
-- migration: 006_verdict_sequence.sql
ALTER TABLE media_verdicts RENAME TO old_media_verdicts;
CREATE TABLE media_verdicts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    previous TEXT NOT NULL,
    created_at INTEGER NOT NULL DEFAULT 0
);
INSERT INTO media_verdicts(id,media_id,previous) SELECT id,media_id,previous FROM old_media_verdicts;
DROP TABLE old_media_verdicts;
CREATE INDEX media_verdicts_item ON media_verdicts(media_id,id DESC);
ALTER TABLE media ADD COLUMN legacy_item_id TEXT;
CREATE INDEX media_legacy_item ON media(account_id, legacy_item_id) WHERE legacy_item_id IS NOT NULL;
-- migration: 007_gallery_staging.sql
ALTER TABLE jobs ADD COLUMN staged_set TEXT NOT NULL DEFAULT '';
ALTER TABLE media ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0,1));
-- migration: 008_push.sql
CREATE TABLE push_subscriptions (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    device_id TEXT NOT NULL,
    label TEXT NOT NULL,
    endpoint TEXT NOT NULL UNIQUE,
    auth TEXT NOT NULL,
    p256dh TEXT NOT NULL,
    subscribed_at INTEGER NOT NULL,
    PRIMARY KEY (account_id, device_id)
);

CREATE TABLE push_preferences (
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    job_done INTEGER NOT NULL,
    job_failed INTEGER NOT NULL,
    dream_quota INTEGER NOT NULL,
    dream_paused INTEGER NOT NULL
);
-- migration: 009_parity.sql
ALTER TABLE media ADD COLUMN source TEXT NOT NULL DEFAULT 'generation';
ALTER TABLE media ADD COLUMN favourite INTEGER NOT NULL DEFAULT 0;
ALTER TABLE media ADD COLUMN viewed_at INTEGER;
ALTER TABLE media ADD COLUMN review TEXT NOT NULL DEFAULT 'pending';
ALTER TABLE media ADD COLUMN review_note TEXT NOT NULL DEFAULT '';
CREATE INDEX media_favourites ON media(account_id, created_at, id) WHERE favourite=1 AND deleted_at IS NULL AND hidden=0;

CREATE TABLE gallery_collections (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    name TEXT NOT NULL,
    PRIMARY KEY(account_id,id)
);
CREATE TABLE gallery_collection_media (
    account_id INTEGER NOT NULL,
    collection_id TEXT NOT NULL,
    media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    PRIMARY KEY(account_id,collection_id,media_id),
    FOREIGN KEY(account_id,collection_id) REFERENCES gallery_collections(account_id,id) ON DELETE CASCADE
);

CREATE TABLE reference_assets (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY(account_id,media_id)
);

CREATE TABLE account_preferences (
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    value TEXT NOT NULL CHECK(json_valid(value) AND json_type(value)='object')
);

ALTER TABLE sessions ADD COLUMN public_id TEXT NOT NULL DEFAULT '';
ALTER TABLE sessions ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0;
UPDATE sessions SET public_id=lower(hex(randomblob(16)));
CREATE UNIQUE INDEX session_public_id ON sessions(public_id);
CREATE INDEX sessions_account ON sessions(account_id,expires_at DESC);

CREATE TABLE prompt_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    prompt TEXT NOT NULL,
    model TEXT NOT NULL,
    kind TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    pinned INTEGER NOT NULL DEFAULT 0,
    UNIQUE(account_id,prompt)
);
CREATE INDEX prompt_recent ON prompt_history(account_id,pinned DESC,updated_at DESC,id DESC);
CREATE TRIGGER prompt_history_job AFTER INSERT ON jobs
WHEN new.staged_set='' AND json_type(new.request,'$.prompt')='text'
    AND length(trim(new.request->>'prompt')) BETWEEN 1 AND 16384
    AND coalesce((SELECT value->>'promptHistory' FROM account_preferences WHERE account_id=new.account_id),1)=1
BEGIN
    INSERT INTO prompt_history(account_id,prompt,model,kind,updated_at)
    VALUES(new.account_id,new.request->>'prompt',new.model,new.kind,new.created_at)
    ON CONFLICT(account_id,prompt) DO UPDATE SET model=excluded.model,kind=excluded.kind,updated_at=excluded.updated_at;
    DELETE FROM prompt_history WHERE id IN (
       SELECT id FROM prompt_history WHERE account_id=new.account_id AND pinned=0
       ORDER BY updated_at DESC,id DESC LIMIT -1 OFFSET 500);
END;

CREATE TABLE queue_controls (
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    paused INTEGER NOT NULL
);
ALTER TABLE jobs ADD COLUMN queue_position INTEGER NOT NULL DEFAULT 0;
CREATE INDEX jobs_account_time ON jobs(account_id,created_at DESC);
ALTER TABLE jobs ADD COLUMN archived_at INTEGER;
ALTER TABLE jobs ADD COLUMN result_set TEXT NOT NULL DEFAULT '';
-- migration: 010_linked_jobs.sql
ALTER TABLE jobs ADD COLUMN linked INTEGER NOT NULL DEFAULT 0;
-- migration: 011_apns.sql
ALTER TABLE push_subscriptions ADD COLUMN provider TEXT NOT NULL DEFAULT 'web'
    CHECK (provider IN ('web', 'apns'));
ALTER TABLE push_preferences ADD COLUMN unread INTEGER NOT NULL DEFAULT 0;
-- migration: 012_job_start.sql
ALTER TABLE jobs ADD COLUMN started_at INTEGER;
-- migration: 013_legacy_sync.sql
ALTER TABLE media ADD COLUMN legacy_hash TEXT;
CREATE TABLE legacy_hashes (
    kind TEXT NOT NULL,
    key TEXT NOT NULL,
    hash TEXT NOT NULL,
    PRIMARY KEY (kind, key)
);
-- migration: 014_legacy_tombstones.sql
CREATE TABLE legacy_tombstones (
    legacy_key TEXT PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL
);
-- migration: 015_share_salts.sql
ALTER TABLE media_shares ADD COLUMN salt TEXT NOT NULL DEFAULT '';
-- migration: 016_typed_preferences.sql
UPDATE account_preferences SET value=CASE WHEN json_type(value,'$.promptHistory') IN ('true','false')
    THEN json_object('promptHistory',json(value->'$.promptHistory')) ELSE '{}' END;
-- migration: 017_queue_groups.sql
ALTER TABLE jobs ADD COLUMN group_id INTEGER;
CREATE INDEX jobs_group ON jobs(account_id, coalesce(group_id, id));

CREATE TABLE queue_group_holds (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    group_id INTEGER NOT NULL,
    PRIMARY KEY(account_id, group_id)
);

CREATE TABLE queue_hold (
    id INTEGER PRIMARY KEY CHECK(id = 1)
);
-- migration: 018_unlink_reruns.sql
-- Recreate and More jobs were marked linked, so they could never be retried. Only Dream jobs
-- (and comparison jobs, which the Compare plugin marks again) are linked.
UPDATE jobs SET linked = 0 WHERE linked = 1 AND staged_set NOT LIKE 'dream:%';
-- migration: 019_admin.sql
CREATE TABLE usage_statistics (
    day INTEGER NOT NULL,
    action TEXT NOT NULL,
    surface TEXT NOT NULL,
    outcome TEXT NOT NULL,
    wait TEXT NOT NULL,
    count INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (day, action, surface, outcome, wait)
);

CREATE TABLE studio_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL CHECK (json_valid(value))
);

-- Bytes an item's original and thumbnail take; NULL until measured.
ALTER TABLE media ADD COLUMN bytes INTEGER;
CREATE INDEX media_unmeasured ON media(id) WHERE bytes IS NULL;
-- migration: 020_gallery_finding.sql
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
-- migration: 021_model_capabilities.sql
-- The capabilities each model's card showed while it was resident, since Radiance lists a cold
-- model without them, and the kind a plugin's model entry (Library's) names for a model never seen
-- resident.
CREATE TABLE model_capabilities (
    model TEXT PRIMARY KEY,
    card TEXT CHECK (json_valid(card)),
    fallback_kind TEXT
) WITHOUT ROWID;
-- migration: 022_media_tags_insert.sql
-- Media can arrive with tags, such as a legacy caption's.
CREATE TRIGGER media_tags_insert AFTER INSERT ON media BEGIN
    INSERT OR IGNORE INTO media_tags SELECT new.id, new.account_id, value FROM json_each(new.tags) WHERE type = 'text';
END;
-- migration: 023_job_origin.sql
ALTER TABLE jobs ADD COLUMN origin TEXT NOT NULL DEFAULT '' CHECK (origin IN ('', 'chat', 'dream'));
-- migration: 024_apns_environment.sql
-- The APNs environment each iPhone registration's token belongs to. Registrations from before it
-- named none, so they go; the app registers its token again at launch.
DELETE FROM push_subscriptions WHERE provider = 'apns';
ALTER TABLE push_subscriptions ADD COLUMN environment TEXT CHECK (environment IN ('sandbox', 'production'));
-- migration: 025_job_retried.sql
ALTER TABLE jobs ADD COLUMN retried INTEGER NOT NULL DEFAULT 0;
-- migration: 026_origin_detail.sql
-- The client that made chat work, such as the MCP client's name.
ALTER TABLE media ADD COLUMN origin_detail TEXT NOT NULL DEFAULT '';
ALTER TABLE jobs ADD COLUMN origin_detail TEXT NOT NULL DEFAULT '';
-- migration: 027_settings.sql
-- Each save of a setting counts up its version, so an edit can name the version it read.
ALTER TABLE studio_settings ADD COLUMN version INTEGER NOT NULL DEFAULT 1;

-- Where Work Runs names Dream's local backend radiance, as Dream's cards do.
UPDATE studio_settings SET value=json_set(value,'$.dreamImageBackend','radiance')
    WHERE key='work' AND value->>'$.dreamImageBackend'='local';
UPDATE studio_settings SET value=json_set(value,'$.dreamVideoBackend','radiance')
    WHERE key='work' AND value->>'$.dreamVideoBackend'='local';
-- migration: 028_model_family.sql
-- The family a plugin's model entry (Library's) names, such as sdxl, which LoRAs are matched by.
ALTER TABLE model_capabilities ADD COLUMN family TEXT;
-- migration: 029_sets_and_comparisons.sql
CREATE TABLE set_titles (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    set_id TEXT NOT NULL,
    title TEXT NOT NULL,
    PRIMARY KEY (account_id, set_id)
) WITHOUT ROWID;

-- The media in any comparison. The Compare plugin replaces this empty view with its own once enabled.
CREATE VIEW compared_media(media_id) AS SELECT NULL WHERE 0;
-- migration: 030_media_upscale.sql
-- The hidden upscaled copy an upscale job made of an image, which goes to and from the trash
-- with it.
ALTER TABLE media ADD COLUMN upscale_id INTEGER REFERENCES media(id) ON DELETE SET NULL;
CREATE TRIGGER media_upscale_trash AFTER UPDATE OF deleted_at ON media WHEN new.upscale_id IS NOT NULL BEGIN
    UPDATE media SET deleted_at = new.deleted_at WHERE id = new.upscale_id;
END;
-- migration: 031_media_revisions.sql
-- Each account's media revision moves with every change to its media, so summaries computed from
-- them can be kept until it does.
CREATE TABLE media_revisions (
    account_id INTEGER PRIMARY KEY,
    revision INTEGER NOT NULL
);
CREATE TRIGGER media_revision_insert AFTER INSERT ON media BEGIN
    INSERT INTO media_revisions VALUES (new.account_id, 1) ON CONFLICT DO UPDATE SET revision = revision + 1;
END;
CREATE TRIGGER media_revision_update AFTER UPDATE ON media BEGIN
    INSERT INTO media_revisions VALUES (old.account_id, 1), (new.account_id, 1) ON CONFLICT DO UPDATE SET revision = revision + 1;
END;
CREATE TRIGGER media_revision_delete AFTER DELETE ON media BEGIN
    INSERT INTO media_revisions VALUES (old.account_id, 1) ON CONFLICT DO UPDATE SET revision = revision + 1;
END;
-- migration: 032_trigger_conflicts.sql
-- An UPSERT's conflict policy overrides OR IGNORE inside the triggers it fires, so these use
-- ON CONFLICT DO NOTHING, which holds under any outer statement.
DROP TRIGGER media_tags_insert;
CREATE TRIGGER media_tags_insert AFTER INSERT ON media BEGIN
    INSERT INTO media_tags SELECT new.id, new.account_id, value FROM json_each(new.tags) WHERE type = 'text' ON CONFLICT DO NOTHING;
END;
DROP TRIGGER media_tags_update;
CREATE TRIGGER media_tags_update AFTER UPDATE OF tags, account_id ON media BEGIN
    DELETE FROM media_tags WHERE media_id = new.id;
    INSERT INTO media_tags SELECT new.id, new.account_id, value FROM json_each(new.tags) WHERE type = 'text' ON CONFLICT DO NOTHING;
END;
DROP TRIGGER media_loras_insert;
CREATE TRIGGER media_loras_insert AFTER INSERT ON media BEGIN
    INSERT INTO media_loras SELECT media_id, account_id, name FROM media_lora_names WHERE media_id = new.id ON CONFLICT DO NOTHING;
END;
DROP TRIGGER media_loras_update;
CREATE TRIGGER media_loras_update AFTER UPDATE OF params, account_id ON media BEGIN
    DELETE FROM media_loras WHERE media_id = new.id;
    INSERT INTO media_loras SELECT media_id, account_id, name FROM media_lora_names WHERE media_id = new.id ON CONFLICT DO NOTHING;
END;
-- migration: 033_media_origin.sql
-- Each item and job names one origin (who asked), an optional reference within it (a conversation,
-- a project, a comparison or a URL) and the action that made it from its parent; source folds into
-- origin and action. The old origin columns' checks can't widen, so new columns replace them.
ALTER TABLE media ADD COLUMN origin_next TEXT NOT NULL DEFAULT 'composer'
    CHECK (origin_next IN ('composer','chat','mcp','dream','compare','upload','share','import','civitai','reddit'));
ALTER TABLE media ADD COLUMN origin_ref TEXT NOT NULL DEFAULT '';
ALTER TABLE media ADD COLUMN action TEXT NOT NULL DEFAULT ''
    CHECK (action IN ('','edit','recreate','animate','extend','upscale','frame','video-edit'));

UPDATE media SET origin_next = CASE
    WHEN origin = 'dream' THEN 'dream'
    -- Legacy's chat was LibreChat over MCP; Studio's own chat names no client.
    WHEN origin = 'chat' AND (origin_detail <> '' OR legacy_key IS NOT NULL) THEN 'mcp'
    WHEN origin = 'chat' THEN 'chat'
    WHEN source = 'upload' THEN 'upload'
    WHEN source = 'import' AND set_id LIKE 'reddit:%' THEN 'reddit'
    WHEN source = 'import' THEN 'import'
    ELSE 'composer' END,
  origin_detail = CASE WHEN origin = 'chat' AND origin_detail = '' AND legacy_key IS NOT NULL THEN 'LibreChat' ELSE origin_detail END,
  action = CASE
    WHEN source = 'frame' THEN 'frame'
    WHEN source = 'edit' THEN 'video-edit'
    WHEN id IN (SELECT upscale_id FROM media WHERE upscale_id IS NOT NULL) THEN 'upscale'
    WHEN kind = 'video' AND parent_id IN (SELECT id FROM media WHERE kind = 'image') THEN 'animate'
    ELSE '' END;

ALTER TABLE media DROP COLUMN origin;
ALTER TABLE media DROP COLUMN source;
ALTER TABLE media RENAME COLUMN origin_next TO origin;
UPDATE media SET origin_ref = coalesce(params->>'$.source', ''), origin_detail = coalesce('r/' || (params->>'$.subreddit'), '')
WHERE origin = 'reddit';

ALTER TABLE jobs ADD COLUMN origin_next TEXT NOT NULL DEFAULT 'composer'
    CHECK (origin_next IN ('composer','chat','mcp','dream','compare','upload','share','import','civitai','reddit'));
ALTER TABLE jobs ADD COLUMN origin_ref TEXT NOT NULL DEFAULT '';
ALTER TABLE jobs ADD COLUMN action TEXT NOT NULL DEFAULT ''
    CHECK (action IN ('','edit','recreate','animate','extend','upscale','frame','video-edit'));
UPDATE jobs SET origin_next = CASE
    WHEN origin = 'chat' AND origin_detail <> '' THEN 'mcp'
    WHEN origin IN ('chat','dream') THEN origin
    ELSE 'composer' END,
  action = CASE WHEN kind = 'upscale' THEN 'upscale' ELSE '' END;
ALTER TABLE jobs DROP COLUMN origin;
ALTER TABLE jobs RENAME COLUMN origin_next TO origin;

-- Saved views filtered uploads by source; they now name the upload origins. Chat covered MCP and
-- Neither covered Composer.
UPDATE gallery_views SET filters = json_remove(json_set(filters, '$.origins', json(CASE
    WHEN filters->>'$.source' = 'upload' THEN '["upload","share"]'
    ELSE (SELECT json_group_array(m.column2) FROM json_each(filters, '$.origins') e
        JOIN (VALUES ('chat','chat'), ('chat','mcp'), ('dream','dream'), ('other','composer')) m ON m.column1 = e.value) END)), '$.source')
WHERE filters->>'$.source' IS NOT NULL OR json_type(filters, '$.origins') = 'array';
UPDATE gallery_views SET filters = json_remove(filters, '$.origins') WHERE filters->'$.origins' = '[]';
-- migration: 034_runs.sql
-- A run is what was submitted together: results of jobs admitted as one group share the group's
-- set, which takes over any title one of their sets had.
CREATE TEMP TABLE run_moves AS
SELECT DISTINCT j.account_id, CAST(j.id AS TEXT) AS old, CAST(j.group_id AS TEXT) AS new
FROM jobs j WHERE j.group_id IS NOT NULL AND j.group_id <> j.id;
UPDATE media SET set_id = m.new FROM run_moves m WHERE media.account_id = m.account_id AND media.set_id = m.old;
INSERT INTO set_titles SELECT t.account_id, m.new, t.title FROM set_titles t
JOIN run_moves m ON m.account_id = t.account_id AND m.old = t.set_id WHERE true
ON CONFLICT DO NOTHING;
DELETE FROM set_titles WHERE EXISTS (SELECT 1 FROM run_moves m WHERE m.account_id = set_titles.account_id AND m.old = set_titles.set_id);
DROP TABLE run_moves;

-- The gallery lists one thread's items, such as a chat's.
CREATE INDEX media_origin_ref ON media (account_id, origin_ref) WHERE origin_ref <> '';
-- migration: 035_drop_legacy_sync.sql
-- The legacy sync is gone; its change hashes and tombstones have no reader.
DROP TABLE legacy_hashes;
DROP TABLE legacy_tombstones;
ALTER TABLE media DROP COLUMN legacy_hash;
-- migration: 036_drop_apns.sql
-- Studio no longer delivers to the iPhone app, so its registrations and their columns go.
DELETE FROM push_subscriptions WHERE provider = 'apns';
ALTER TABLE push_subscriptions DROP COLUMN environment;
ALTER TABLE push_subscriptions DROP COLUMN provider;
-- migration: 037_jobs_status.sql
-- Jobs are never pruned, so the queue and background work find unfinished ones by status.
CREATE INDEX jobs_status ON jobs(status, account_id);
-- migration: 038_media_job.sql
-- The job that made an item, so reading its run needs no scan of every job's results.
ALTER TABLE media ADD COLUMN job_id INTEGER REFERENCES jobs(id) ON DELETE SET NULL;
UPDATE media SET job_id = made.job FROM (SELECT r.value AS media_id, j.account_id, max(j.id) AS job
    FROM jobs j, json_each(j.result_ids) r GROUP BY r.value, j.account_id) made
WHERE media.id = made.media_id AND media.account_id = made.account_id;
CREATE INDEX media_job ON media(job_id);
-- migration: 039_compared_media.sql
-- A comparison includes an item itself or the job that made it. The Compare plugin replaces this
-- empty view with its own once enabled.
DROP VIEW compared_media;
CREATE VIEW compared_media(media_id, job_id) AS SELECT NULL, NULL WHERE 0;
-- migration: 040_media_embedded.sql
-- Whether an item has a vector, kept by triggers, so finding items to embed reads an index
-- rather than every item.
ALTER TABLE media ADD COLUMN embedded INTEGER NOT NULL DEFAULT 0 CHECK (embedded IN (0, 1));
UPDATE media SET embedded = 1 WHERE id IN (SELECT media_id FROM media_vectors);
CREATE INDEX media_unembedded ON media(id) WHERE embedded = 0 AND deleted_at IS NULL AND (hidden = 0 OR set_id <> '');
CREATE TRIGGER media_vectors_insert AFTER INSERT ON media_vectors BEGIN
    UPDATE media SET embedded = 1 WHERE id = new.media_id;
END;
CREATE TRIGGER media_vectors_delete AFTER DELETE ON media_vectors BEGIN
    UPDATE media SET embedded = 0 WHERE id = old.media_id;
END;
-- A vector changes nothing the gallery shows, so it leaves the media revision alone.
DROP TRIGGER media_revision_update;
CREATE TRIGGER media_revision_update AFTER UPDATE ON media WHEN old.embedded = new.embedded BEGIN
    INSERT INTO media_revisions VALUES (old.account_id, 1), (new.account_id, 1) ON CONFLICT DO UPDATE SET revision = revision + 1;
END;
-- migration: 041_drop_gallery_work.sql
-- The gallery always shows the account's unfinished work, so its preference goes.
UPDATE account_preferences SET value = json_remove(value, '$.galleryWork');
-- migration: 042_lora_access.sql
-- Groups alone decide LoRA access, so no account keeps its own opt-out.
UPDATE accounts SET feature_off = json_remove(feature_off, '$.loras') WHERE json_type(feature_off, '$.loras') IS NOT NULL;
-- migration: 043_lookup_indexes.sql
-- Deleting an item looks up every row that references it, so each reference has an index.
CREATE INDEX jobs_parent ON jobs(parent_id);
CREATE INDEX media_parent_id ON media(parent_id);
CREATE INDEX media_upscale ON media(upscale_id);
CREATE INDEX media_ingests_media ON media_ingests(media_id);
CREATE INDEX gallery_collection_media_media ON gallery_collection_media(media_id);
CREATE INDEX reference_assets_media ON reference_assets(media_id);
-- Dream reads the most recently finished jobs.
CREATE INDEX jobs_updated ON jobs(updated_at);
-- migration: 044_drop_job_retried.sql
ALTER TABLE jobs DROP COLUMN retried;
-- migration: 045_prompt_fields.sql
-- Recent keeps the prompt and the negative prompt apart, counts each one's runs, and treats a
-- prompt that differs only in case or surrounding space as the same one.
DROP TRIGGER prompt_history_job;
ALTER TABLE prompt_history RENAME TO old_prompt_history;
CREATE TABLE prompt_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    field TEXT NOT NULL,
    prompt TEXT NOT NULL,
    model TEXT NOT NULL,
    kind TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    pinned INTEGER NOT NULL DEFAULT 0,
    uses INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX prompt_text ON prompt_history(account_id,field,lower(trim(prompt)));
INSERT OR IGNORE INTO prompt_history(id,account_id,field,prompt,model,kind,updated_at,pinned,uses)
    SELECT id,account_id,'prompt',trim(prompt),model,kind,updated_at,pinned,1 FROM old_prompt_history
    ORDER BY pinned DESC,updated_at DESC,id DESC;
DROP TABLE old_prompt_history;
CREATE INDEX prompt_recent ON prompt_history(account_id,field,pinned DESC,updated_at DESC,id DESC);
CREATE TRIGGER prompt_history_job AFTER INSERT ON jobs
WHEN new.staged_set=''
    AND coalesce((SELECT value->>'promptHistory' FROM account_preferences WHERE account_id=new.account_id),1)=1
BEGIN
    INSERT INTO prompt_history(account_id,field,prompt,model,kind,updated_at,uses)
    SELECT new.account_id,field,trim(text),new.model,new.kind,new.created_at,1 FROM (
        SELECT 'prompt' AS field,new.request->>'prompt' AS text WHERE json_type(new.request,'$.prompt')='text'
        UNION ALL
        SELECT 'negative',new.request->>'negative_prompt' WHERE json_type(new.request,'$.negative_prompt')='text'
    ) WHERE length(trim(text)) BETWEEN 1 AND 16384
    ON CONFLICT(account_id,field,lower(trim(prompt))) DO UPDATE SET prompt=excluded.prompt,model=excluded.model,
        kind=excluded.kind,updated_at=excluded.updated_at,uses=uses+1;
    DELETE FROM prompt_history WHERE id IN (
       SELECT id FROM prompt_history WHERE account_id=new.account_id AND pinned=0
       ORDER BY updated_at DESC,id DESC LIMIT -1 OFFSET 500);
END;
-- migration: 046_account_passwords.sql
-- Local sign-in's password for an account, as a bcrypt hash; NULL for single sign-on accounts.
ALTER TABLE accounts ADD COLUMN password_hash TEXT;
-- migration: 047_job_resubmitted.sql
-- A job Studio sent again after a restart, its own or Radiance's; it is sent again only once.
ALTER TABLE jobs ADD COLUMN resubmitted INTEGER NOT NULL DEFAULT 0;
-- migration: 048_drop_dead_schema.sql
DROP INDEX accounts_legacy;
ALTER TABLE accounts DROP COLUMN legacy_id;
DROP TABLE plugin_migrations;
-- migration: 049_media_issue.sql
ALTER TABLE media ADD COLUMN issue TEXT NOT NULL DEFAULT '';
UPDATE media SET issue = review_note, review_note = '', review = 'reviewed' WHERE review = 'reported';
-- migration: 050_drop_result_ids.sql
-- A job's results are the media that name it in media.job_id.
UPDATE media SET job_id = made.job FROM (SELECT r.value AS media_id, j.account_id, max(j.id) AS job
    FROM jobs j, json_each(j.result_ids) r GROUP BY r.value, j.account_id) made
WHERE media.job_id IS NULL AND media.id = made.media_id AND media.account_id = made.account_id;
ALTER TABLE jobs DROP COLUMN result_ids;
-- migration: 051_media_thumbhash.sql
ALTER TABLE media ADD COLUMN thumbhash TEXT NOT NULL DEFAULT '';
-- migration: 052_drop_legacy_import.sql
DROP INDEX media_legacy;
DROP INDEX media_legacy_item;
ALTER TABLE media DROP COLUMN legacy_key;
ALTER TABLE media DROP COLUMN legacy_item_id;
DROP TABLE legacy_import_records;
-- migration: 053_job_provider.sql
-- A job's kind is what it makes (image, video or upscale) and its provider where it runs, instead
-- of kinds such as cloud.image. Work's Dream settings name a provider too.
CREATE TABLE jobs_new (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('image', 'video', 'upscale')),
    provider TEXT NOT NULL DEFAULT 'radiance' CHECK (provider IN ('radiance', 'cloud')),
    model TEXT NOT NULL,
    request TEXT NOT NULL CHECK (json_valid(request)),
    parent_id INTEGER REFERENCES media(id) ON DELETE SET NULL,
    status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'cancelling', 'done', 'failed', 'cancelled')),
    progress INTEGER NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
    error TEXT NOT NULL DEFAULT '',
    radiance_id TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    staged_set TEXT NOT NULL DEFAULT '',
    queue_position INTEGER NOT NULL DEFAULT 0,
    archived_at INTEGER,
    result_set TEXT NOT NULL DEFAULT '',
    linked INTEGER NOT NULL DEFAULT 0,
    started_at INTEGER,
    group_id INTEGER,
    origin_detail TEXT NOT NULL DEFAULT '',
    origin TEXT NOT NULL DEFAULT 'composer'
        CHECK (origin IN ('composer','chat','mcp','dream','compare','upload','share','import','civitai','reddit')),
    origin_ref TEXT NOT NULL DEFAULT '',
    action TEXT NOT NULL DEFAULT ''
        CHECK (action IN ('','edit','recreate','animate','extend','upscale','frame','video-edit')),
    resubmitted INTEGER NOT NULL DEFAULT 0
);
INSERT INTO jobs_new (id, account_id, kind, provider, model, request, parent_id, status, progress, error, radiance_id, created_at,
    updated_at, staged_set, queue_position, archived_at, result_set, linked, started_at, group_id, origin_detail, origin, origin_ref,
    action, resubmitted)
SELECT id, account_id, CASE WHEN kind LIKE 'cloud.%' THEN substr(kind, 7) ELSE kind END,
    CASE WHEN kind LIKE 'cloud.%' THEN 'cloud' ELSE 'radiance' END, model, request, parent_id, status,
    min(max(progress, 0), 100), error, radiance_id, created_at, updated_at, staged_set, queue_position, archived_at, result_set,
    linked, started_at, group_id, origin_detail, origin, origin_ref, action, resubmitted
FROM jobs;
DELETE FROM sqlite_sequence WHERE name = 'jobs_new';
INSERT INTO sqlite_sequence SELECT 'jobs_new', seq FROM sqlite_sequence WHERE name = 'jobs';
DROP TABLE jobs;
ALTER TABLE jobs_new RENAME TO jobs;
CREATE INDEX jobs_account_id ON jobs (account_id, id DESC);
CREATE INDEX jobs_account_time ON jobs(account_id,created_at DESC);
CREATE INDEX jobs_group ON jobs(account_id, coalesce(group_id, id));
CREATE INDEX jobs_parent ON jobs(parent_id);
CREATE INDEX jobs_status ON jobs(status, account_id);
CREATE INDEX jobs_updated ON jobs(updated_at);
CREATE TRIGGER prompt_history_job AFTER INSERT ON jobs
WHEN new.staged_set=''
    AND coalesce((SELECT value->>'promptHistory' FROM account_preferences WHERE account_id=new.account_id),1)=1
BEGIN
    INSERT INTO prompt_history(account_id,field,prompt,model,kind,updated_at,uses)
    SELECT new.account_id,field,trim(text),new.model,new.kind,new.created_at,1 FROM (
        SELECT 'prompt' AS field,new.request->>'prompt' AS text WHERE json_type(new.request,'$.prompt')='text'
        UNION ALL
        SELECT 'negative',new.request->>'negative_prompt' WHERE json_type(new.request,'$.negative_prompt')='text'
    ) WHERE length(trim(text)) BETWEEN 1 AND 16384
    ON CONFLICT(account_id,field,lower(trim(prompt))) DO UPDATE SET prompt=excluded.prompt,model=excluded.model,
        kind=excluded.kind,updated_at=excluded.updated_at,uses=uses+1;
    DELETE FROM prompt_history WHERE id IN (
       SELECT id FROM prompt_history WHERE account_id=new.account_id AND pinned=0
       ORDER BY updated_at DESC,id DESC LIMIT -1 OFFSET 500);
END;

UPDATE prompt_history SET kind = substr(kind, 7) WHERE kind LIKE 'cloud.%';

UPDATE studio_settings SET value = json_remove(json_set(json_set(value, '$.dreamImageProvider', value->>'$.dreamImageBackend'),
    '$.dreamVideoProvider', value->>'$.dreamVideoBackend'), '$.dreamImageBackend', '$.dreamVideoBackend')
WHERE key = 'work' AND json_type(value, '$.dreamImageBackend') IS NOT NULL AND json_type(value, '$.dreamVideoBackend') IS NOT NULL;
-- migration: 054_compared_media_comparison.sql
-- The Compare plugin replaces this empty view with its own once enabled.
DROP VIEW compared_media;
CREATE VIEW compared_media(media_id, job_id, comparison_id) AS SELECT NULL, NULL, NULL WHERE 0;
-- migration: 055_job_request.sql
-- A job's request is what Studio sends to Radiance. Its references, chosen trigger words, upscale,
-- prompt enhancement and fallback are Studio's own, and the settings its lists show are read from it once, at insert.
CREATE TABLE job_references (
    job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    media_id INTEGER REFERENCES media(id) ON DELETE SET NULL,
    role TEXT NOT NULL CHECK (role IN ('reference', 'start', 'end')),
    PRIMARY KEY (job_id, position)
) WITHOUT ROWID;
CREATE INDEX job_references_media ON job_references(media_id);
INSERT INTO job_references(job_id, position, media_id, role)
SELECT id, position, (SELECT m.id FROM media m WHERE m.id = ref), CASE WHEN role IN ('reference', 'start', 'end') THEN role
    WHEN kind = 'video' THEN 'start' ELSE 'reference' END
FROM (SELECT j.id, j.kind, r.key AS position, CASE r.type WHEN 'object' THEN r.value ->> 'id' ELSE r.value END AS ref,
    coalesce(nullif(j.request ->> ('$.referenceRoles[' || r.key || ']'), ''), CASE r.type WHEN 'object' THEN r.value ->> 'role' END) AS role
    FROM jobs j, json_each(j.request, '$.referenceIds') r WHERE json_type(j.request, '$.referenceIds') = 'array');

ALTER TABLE jobs ADD COLUMN fallback TEXT NOT NULL DEFAULT '';
ALTER TABLE jobs ADD COLUMN lora_triggers TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(lora_triggers));
ALTER TABLE jobs ADD COLUMN upscale_after INTEGER NOT NULL DEFAULT 0 CHECK (upscale_after IN (0, 1));
ALTER TABLE jobs ADD COLUMN enhance TEXT NOT NULL DEFAULT '';
ALTER TABLE jobs ADD COLUMN prompt TEXT NOT NULL DEFAULT '';
ALTER TABLE jobs ADD COLUMN negative_prompt TEXT NOT NULL DEFAULT '';
ALTER TABLE jobs ADD COLUMN size TEXT NOT NULL DEFAULT '';
ALTER TABLE jobs ADD COLUMN aspect_ratio TEXT NOT NULL DEFAULT '';
ALTER TABLE jobs ADD COLUMN seconds TEXT NOT NULL DEFAULT '';
ALTER TABLE jobs ADD COLUMN seed INTEGER;
ALTER TABLE jobs ADD COLUMN steps INTEGER;
ALTER TABLE jobs ADD COLUMN count INTEGER;
ALTER TABLE jobs ADD COLUMN loras TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(loras));
UPDATE jobs SET
    fallback = coalesce(CASE WHEN json_type(request, '$.fallbackFrom.message') = 'text' THEN request ->> '$.fallbackFrom.message' END, ''),
    lora_triggers = CASE WHEN json_type(request, '$.loraTriggers') = 'object' THEN request -> '$.loraTriggers' ELSE '{}' END,
    upscale_after = coalesce(json_type(request, '$.upscaleAfter') = 'true', 0),
    enhance = CASE WHEN json_type(request, '$.enhance') = 'text' THEN request ->> '$.enhance' ELSE '' END,
    prompt = CASE WHEN json_type(request, '$.prompt') = 'text' THEN request ->> '$.prompt' ELSE '' END,
    negative_prompt = CASE WHEN json_type(request, '$.negative_prompt') = 'text' THEN request ->> '$.negative_prompt' ELSE '' END,
    size = CASE WHEN json_type(request, '$.size') = 'text' THEN request ->> '$.size' ELSE '' END,
    aspect_ratio = CASE WHEN json_type(request, '$.aspect_ratio') = 'text' THEN request ->> '$.aspect_ratio' ELSE '' END,
    seconds = CASE WHEN json_type(request, '$.seconds') IN ('text', 'integer', 'real') THEN request ->> '$.seconds' ELSE '' END,
    seed = CASE WHEN json_type(request, '$.seed') = 'integer' THEN request ->> '$.seed' END,
    steps = coalesce(CASE WHEN json_type(request, '$.num_inference_steps') = 'integer' THEN request ->> '$.num_inference_steps' END,
        CASE WHEN json_type(request, '$.steps') = 'integer' THEN request ->> '$.steps' END),
    count = CASE WHEN json_type(request, '$.n') = 'integer' THEN request ->> '$.n' END,
    loras = (SELECT json_group_array(value) FROM json_each(request, '$.loras') WHERE type = 'text'),
    request = json_remove(request, '$.enhance', '$.fallbackFrom', '$.loraTriggers', '$.referenceIds', '$.referenceRoles', '$.upscaleAfter');

DROP TRIGGER prompt_history_job;
CREATE TRIGGER prompt_history_job AFTER INSERT ON jobs
WHEN new.staged_set=''
    AND coalesce((SELECT value->>'promptHistory' FROM account_preferences WHERE account_id=new.account_id),1)=1
BEGIN
    INSERT INTO prompt_history(account_id,field,prompt,model,kind,updated_at,uses)
    SELECT new.account_id,field,trim(text),new.model,new.kind,new.created_at,1 FROM (
        SELECT 'prompt' AS field,new.prompt AS text
        UNION ALL
        SELECT 'negative',new.negative_prompt
    ) WHERE length(trim(text)) BETWEEN 1 AND 16384
    ON CONFLICT(account_id,field,lower(trim(prompt))) DO UPDATE SET prompt=excluded.prompt,model=excluded.model,
        kind=excluded.kind,updated_at=excluded.updated_at,uses=uses+1;
    DELETE FROM prompt_history WHERE id IN (
       SELECT id FROM prompt_history WHERE account_id=new.account_id AND pinned=0
       ORDER BY updated_at DESC,id DESC LIMIT -1 OFFSET 500);
END;
-- migration: 056_media_settings.sql
-- An item records what made it as typed settings by Studio's names and its fallback as columns;
-- only an item no job made, such as an import, keeps the metadata it arrived with. Studio writes
-- media_loras itself as it saves an item.
ALTER TABLE media ADD COLUMN settings TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(settings) AND json_type(settings) = 'object');
ALTER TABLE media ADD COLUMN fallback TEXT NOT NULL DEFAULT '';
ALTER TABLE media ADD COLUMN source_metadata TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(source_metadata) AND json_type(source_metadata) = 'object');

CREATE TEMP TABLE media_lora_settings AS
WITH adapters AS (
    SELECT id, params, CASE WHEN json_type(params, '$.loras') IS NOT NULL THEN '$.loras' ELSE '$.lora' END AS path FROM media
), entries AS (
    -- A list of entries, or a lone entry.
    SELECT a.id, a.params, CAST(e.key AS INTEGER) AS position, e.type, e.value FROM adapters a, json_each(a.params, a.path) e
    WHERE json_type(a.params, a.path) = 'array'
    UNION ALL
    SELECT a.id, a.params, 0, json_type(a.params, a.path),
        CASE json_type(a.params, a.path) WHEN 'text' THEN a.params ->> a.path ELSE a.params -> a.path END FROM adapters a
    WHERE json_type(a.params, a.path) = 'text' OR json_type(a.params, a.path || '.name') IS NOT NULL
), named AS (
    SELECT id, params, position,
        CASE WHEN type = 'object' THEN value ->> 'name'
            WHEN value GLOB '*:[0-9.-]*' THEN substr(value, 1, instr(value, ':') - 1) ELSE value END AS name,
        CASE WHEN type = 'object' THEN coalesce(value ->> 'strength', value ->> 'weight', value ->> 'scale', 1)
            WHEN value GLOB '*:[0-9.-]*' THEN CAST(substr(value, instr(value, ':') + 1) AS REAL) ELSE 1 END AS strength
    FROM entries WHERE type = 'text' OR type = 'object' AND coalesce(value ->> 'enabled', 1) <> 0
    UNION ALL
    -- A map of name to strength.
    SELECT a.id, a.params, 0, e.key, e.value FROM adapters a, json_each(a.params, a.path) e
    WHERE json_type(a.params, a.path) = 'object' AND json_type(a.params, a.path || '.name') IS NULL AND e.type IN ('integer', 'real')
)
SELECT id, json_group_array(json(json_patch('{}', json_object('name', trim(name), 'strength', strength, 'triggers',
    CASE WHEN json_type(params, '$.loraTriggers."' || trim(name) || '"') = 'array' THEN json(params -> ('$.loraTriggers."' || trim(name) || '"')) END)))
    ORDER BY position, name) AS loras
FROM named WHERE trim(coalesce(name, '')) <> '' AND strength <> 0 GROUP BY id;

CREATE TEMP TABLE media_reference_settings AS
SELECT id, json_group_array(json_object('id', CAST(ref AS INTEGER), 'role', CASE WHEN role IN ('reference', 'start', 'end') THEN role
    WHEN kind = 'video' THEN 'start' ELSE 'reference' END) ORDER BY position) AS refs
FROM (SELECT m.id, m.kind, CAST(r.key AS INTEGER) AS position, CASE r.type WHEN 'object' THEN r.value ->> 'id' ELSE r.value END AS ref,
    coalesce(nullif(m.params ->> ('$.referenceRoles[' || r.key || ']'), ''), CASE r.type WHEN 'object' THEN r.value ->> 'role' END) AS role
    FROM media m, json_each(m.params, '$.referenceIds') r WHERE json_type(m.params, '$.referenceIds') = 'array')
WHERE CAST(ref AS INTEGER) > 0 GROUP BY id;

UPDATE media SET
    settings = json_patch('{}', json_object(
        'steps', coalesce(CASE WHEN json_type(params, '$.num_inference_steps') = 'integer' THEN params -> '$.num_inference_steps' END,
            CASE WHEN json_type(params, '$.steps') = 'integer' THEN params -> '$.steps' END),
        'guidance', CASE WHEN json_type(params, '$.guidance_scale') IN ('integer', 'real') THEN params -> '$.guidance_scale' END,
        'negative', CASE WHEN json_type(params, '$.negative_prompt') = 'text' THEN nullif(params ->> '$.negative_prompt', '') END,
        'seed', CASE WHEN json_type(params, '$.seed') = 'integer' THEN params -> '$.seed' END,
        'size', CASE WHEN json_type(params, '$.size') = 'text' THEN nullif(params ->> '$.size', '') END,
        'aspect', CASE WHEN json_type(params, '$.aspect_ratio') = 'text' THEN nullif(params ->> '$.aspect_ratio', '') END,
        'seconds', coalesce(CASE WHEN json_type(params, '$.seconds') IN ('integer', 'real') THEN params -> '$.seconds'
            WHEN json_type(params, '$.seconds') = 'text' AND CAST(params ->> '$.seconds' AS REAL) > 0 THEN CAST(params ->> '$.seconds' AS REAL) END,
            CASE WHEN json_type(params, '$.duration') IN ('integer', 'real') THEN params -> '$.duration' END),
        'count', CASE WHEN json_type(params, '$.n') = 'integer' THEN params -> '$.n' END,
        'sampler', CASE WHEN json_type(params, '$.sampler') = 'text' THEN nullif(params ->> '$.sampler', '') END,
        'scheduler', CASE WHEN json_type(params, '$.scheduler') = 'text' THEN nullif(params ->> '$.scheduler', '') END,
        'quality', CASE WHEN json_type(params, '$.quality') = 'text' THEN nullif(params ->> '$.quality', '') END,
        'resolution', CASE WHEN json_type(params, '$.resolution') = 'text' THEN nullif(params ->> '$.resolution', '') END,
        'background', CASE WHEN json_type(params, '$.background') = 'text' THEN nullif(params ->> '$.background', '') END,
        'served', CASE WHEN json_type(params, '$.served') = 'text' THEN nullif(params ->> '$.served', '') END,
        'loras', json((SELECT loras FROM media_lora_settings l WHERE l.id = media.id)),
        'references', json((SELECT refs FROM media_reference_settings r WHERE r.id = media.id)))),
    fallback = CASE WHEN json_type(params, '$.fallbackFrom.message') = 'text' AND params ->> '$.fallbackFrom.message' <> ''
            THEN params ->> '$.fallbackFrom.message'
        WHEN json_type(params, '$.fallbackFrom.model') = 'text' AND params ->> '$.fallbackFrom.model' <> ''
            THEN 'Ran locally instead of ' || (params ->> '$.fallbackFrom.model') || coalesce(': ' || nullif(params ->> '$.fallbackFrom.reason', ''), '')
        ELSE '' END,
    source_metadata = CASE WHEN job_id IS NULL AND json_type(params) = 'object' THEN params ELSE '{}' END;
DROP TABLE media_lora_settings;
DROP TABLE media_reference_settings;

DROP TRIGGER media_loras_insert;
DROP TRIGGER media_loras_update;
DROP VIEW media_lora_names;
ALTER TABLE media DROP COLUMN params;
-- migration: 057_drop_review_note.sql
-- No client sets an item's review note any longer; a report is its issue.
ALTER TABLE media DROP COLUMN review_note;
-- migration: 058_sets.sql
-- A set is a run of results shown together: jobs admitted as one group, a chat or MCP turn, a
-- Dream card, a comparison or a Reddit post. Origin says who made it; origin_ref names a set
-- found again by name, such as a turn's "conversation:turn" or a Reddit post. Staged sets are
-- Dream's, whose results stay hidden until kept. Triggers keep the count of the visible items,
-- the newest's time, the newest (the cover) and the earliest (which names the set).
CREATE TABLE sets (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    origin TEXT NOT NULL
        CHECK (origin IN ('composer','chat','mcp','dream','compare','upload','share','import','civitai','reddit')),
    origin_ref TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL DEFAULT '',
    staged INTEGER NOT NULL DEFAULT 0 CHECK (staged IN (0, 1)),
    created_at INTEGER NOT NULL,
    members INTEGER NOT NULL DEFAULT 0,
    latest INTEGER NOT NULL DEFAULT 0,
    cover_id INTEGER,
    first_id INTEGER
);
CREATE UNIQUE INDEX sets_named ON sets(account_id, origin, origin_ref) WHERE origin_ref <> '';
CREATE INDEX sets_listed ON sets(account_id, latest) WHERE members > 0;

-- Each text set ID becomes a set; a prefixed one keeps its prefix as the origin and the rest as
-- its name, which the Dream and Compare migrations read to find their cards' and comparisons' sets.
CREATE TEMP TABLE set_media AS
SELECT account_id, set_id AS old, min(created_at) AS created_at, origin FROM media WHERE set_id <> '' GROUP BY account_id, set_id;
CREATE TEMP TABLE set_jobs AS
SELECT account_id, coalesce(nullif(staged_set, ''), nullif(result_set, ''), CAST(coalesce(group_id, id) AS TEXT)) AS old,
    min(created_at) AS created_at, origin
FROM jobs GROUP BY 1, 2;
CREATE INDEX temp.set_jobs_old ON set_jobs(account_id, old);
CREATE TEMP TABLE set_moves AS
WITH named AS (
    SELECT account_id, old FROM set_media
    UNION SELECT account_id, staged_set FROM jobs WHERE staged_set <> ''
    UNION SELECT account_id, result_set FROM jobs WHERE result_set <> ''
    UNION SELECT account_id, set_id FROM set_titles
)
SELECT row_number() OVER (ORDER BY account_id, old) AS id, account_id, old,
    CASE WHEN instr(old, ':') > 0 THEN substr(old, 1, instr(old, ':') - 1) END AS prefix,
    CASE WHEN instr(old, ':') > 0 THEN substr(old, instr(old, ':') + 1) ELSE '' END AS ref
FROM named;
CREATE INDEX temp.set_moves_old ON set_moves(account_id, old);
INSERT INTO sets(id, account_id, origin, origin_ref, title, staged, created_at)
SELECT m.id, m.account_id,
    coalesce(CASE WHEN m.prefix IN ('chat', 'mcp', 'dream', 'compare', 'reddit') THEN m.prefix END, sm.origin, sj.origin, 'composer'),
    m.ref, coalesce(t.title, ''), m.prefix IS 'dream', coalesce(sm.created_at, sj.created_at, 0)
FROM set_moves m
LEFT JOIN set_media sm ON sm.account_id = m.account_id AND sm.old = m.old
LEFT JOIN set_jobs sj ON sj.account_id = m.account_id AND sj.old = m.old
LEFT JOIN set_titles t ON t.account_id = m.account_id AND t.set_id = m.old;

DROP INDEX media_set;
DROP INDEX media_unembedded;
ALTER TABLE media ADD COLUMN set_ref INTEGER REFERENCES sets(id) ON DELETE SET NULL;
-- Look each row up by set_moves' index; as a join, SQLite can scan media once per set.
UPDATE media SET set_ref = (SELECT id FROM set_moves m WHERE m.account_id = media.account_id AND m.old = media.set_id)
WHERE EXISTS (SELECT 1 FROM set_moves m WHERE m.account_id = media.account_id AND m.old = media.set_id);
ALTER TABLE media DROP COLUMN set_id;
ALTER TABLE media RENAME COLUMN set_ref TO set_id;
CREATE INDEX media_set ON media(set_id, created_at, id) WHERE set_id IS NOT NULL;
CREATE INDEX media_unembedded ON media(id) WHERE embedded = 0 AND deleted_at IS NULL AND (hidden = 0 OR set_id IS NOT NULL);

-- A job's set: the one it joins, else its group's, made when the group's first result arrives.
DROP TRIGGER prompt_history_job;
ALTER TABLE jobs ADD COLUMN set_id INTEGER REFERENCES sets(id) ON DELETE SET NULL;
UPDATE jobs SET set_id = (SELECT id FROM set_moves m WHERE m.account_id = jobs.account_id
    AND m.old = coalesce(nullif(jobs.staged_set, ''), nullif(jobs.result_set, ''), CAST(coalesce(jobs.group_id, jobs.id) AS TEXT)));
ALTER TABLE jobs DROP COLUMN staged_set;
ALTER TABLE jobs DROP COLUMN result_set;
CREATE INDEX jobs_set ON jobs(set_id) WHERE set_id IS NOT NULL;
-- Dream's staged work isn't the person's prompt, so it stays out of their history.
CREATE TRIGGER prompt_history_job AFTER INSERT ON jobs
WHEN coalesce((SELECT staged FROM sets WHERE id = new.set_id), 0) = 0
    AND coalesce((SELECT value->>'promptHistory' FROM account_preferences WHERE account_id=new.account_id),1)=1
BEGIN
    INSERT INTO prompt_history(account_id,field,prompt,model,kind,updated_at,uses)
    SELECT new.account_id,field,trim(text),new.model,new.kind,new.created_at,1 FROM (
        SELECT 'prompt' AS field,new.prompt AS text
        UNION ALL
        SELECT 'negative',new.negative_prompt
    ) WHERE length(trim(text)) BETWEEN 1 AND 16384
    ON CONFLICT(account_id,field,lower(trim(prompt))) DO UPDATE SET prompt=excluded.prompt,model=excluded.model,
        kind=excluded.kind,updated_at=excluded.updated_at,uses=uses+1;
    DELETE FROM prompt_history WHERE id IN (
       SELECT id FROM prompt_history WHERE account_id=new.account_id AND pinned=0
       ORDER BY updated_at DESC,id DESC LIMIT -1 OFFSET 500);
END;

DROP TABLE set_titles;
DROP TABLE set_moves;
DROP TABLE set_media;
DROP TABLE set_jobs;

CREATE TRIGGER media_set_insert AFTER INSERT ON media WHEN new.set_id IS NOT NULL BEGIN
    UPDATE sets SET
        members = (SELECT count(*) FROM media WHERE set_id = sets.id AND hidden = 0 AND deleted_at IS NULL),
        latest = coalesce((SELECT max(created_at) FROM media WHERE set_id = sets.id AND hidden = 0 AND deleted_at IS NULL), 0),
        cover_id = (SELECT id FROM media WHERE set_id = sets.id AND hidden = 0 AND deleted_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 1),
        first_id = (SELECT id FROM media WHERE set_id = sets.id AND hidden = 0 AND deleted_at IS NULL ORDER BY created_at, id LIMIT 1)
    WHERE id = new.set_id;
END;
CREATE TRIGGER media_set_update AFTER UPDATE OF set_id, hidden, deleted_at, created_at ON media
WHEN old.set_id IS NOT NULL OR new.set_id IS NOT NULL BEGIN
    UPDATE sets SET
        members = (SELECT count(*) FROM media WHERE set_id = sets.id AND hidden = 0 AND deleted_at IS NULL),
        latest = coalesce((SELECT max(created_at) FROM media WHERE set_id = sets.id AND hidden = 0 AND deleted_at IS NULL), 0),
        cover_id = (SELECT id FROM media WHERE set_id = sets.id AND hidden = 0 AND deleted_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 1),
        first_id = (SELECT id FROM media WHERE set_id = sets.id AND hidden = 0 AND deleted_at IS NULL ORDER BY created_at, id LIMIT 1)
    WHERE id IN (old.set_id, new.set_id);
END;
CREATE TRIGGER media_set_delete AFTER DELETE ON media WHEN old.set_id IS NOT NULL BEGIN
    UPDATE sets SET
        members = (SELECT count(*) FROM media WHERE set_id = sets.id AND hidden = 0 AND deleted_at IS NULL),
        latest = coalesce((SELECT max(created_at) FROM media WHERE set_id = sets.id AND hidden = 0 AND deleted_at IS NULL), 0),
        cover_id = (SELECT id FROM media WHERE set_id = sets.id AND hidden = 0 AND deleted_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 1),
        first_id = (SELECT id FROM media WHERE set_id = sets.id AND hidden = 0 AND deleted_at IS NULL ORDER BY created_at, id LIMIT 1)
    WHERE id = old.set_id;
END;
UPDATE sets SET
    members = (SELECT count(*) FROM media WHERE set_id = sets.id AND hidden = 0 AND deleted_at IS NULL),
    latest = coalesce((SELECT max(created_at) FROM media WHERE set_id = sets.id AND hidden = 0 AND deleted_at IS NULL), 0),
    cover_id = (SELECT id FROM media WHERE set_id = sets.id AND hidden = 0 AND deleted_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 1),
    first_id = (SELECT id FROM media WHERE set_id = sets.id AND hidden = 0 AND deleted_at IS NULL ORDER BY created_at, id LIMIT 1);
-- migration: 059_star_hide.sql
-- Likes and favourites become stars, dislikes become hidden items; a hide outranks a star.
DROP TRIGGER IF EXISTS taste_dirty_media_update;
DROP INDEX media_favourites;
ALTER TABLE media RENAME COLUMN verdict TO old_verdict;
ALTER TABLE media ADD COLUMN verdict TEXT NOT NULL DEFAULT 'neutral' CHECK (verdict IN ('star','hide','neutral'));
UPDATE media SET verdict = CASE WHEN old_verdict = 'dislike' THEN 'hide' WHEN old_verdict = 'like' OR favourite = 1 THEN 'star' ELSE 'neutral' END;
ALTER TABLE media DROP COLUMN old_verdict;
ALTER TABLE media DROP COLUMN favourite;
UPDATE media_verdicts SET previous = CASE previous WHEN 'like' THEN 'star' WHEN 'dislike' THEN 'hide' ELSE previous END;
UPDATE gallery_views SET filters = json_remove(CASE
    WHEN filters->>'$.verdict' = 'dislike' THEN json_set(filters, '$.verdict', 'hide')
    WHEN filters->>'$.verdict' = 'like' OR filters->>'$.favourite' = 1 THEN json_set(filters, '$.verdict', 'star')
    ELSE filters END, '$.favourite', '$.excludeDisliked');
-- migration: 060_shuffle_sort.sql
-- The Random and Variety sorts merge into Shuffle, which orders as Variety did.
UPDATE gallery_views SET filters = json_set(filters, '$.sort', 'shuffle') WHERE filters->>'$.sort' IN ('random', 'variety');
-- migration: 061_drop_interface_usage.sql
DROP TABLE usage_statistics;
DELETE FROM studio_settings WHERE key = 'usage-events';
-- migration: 062_job_retry.sql
ALTER TABLE jobs ADD COLUMN temporary INTEGER NOT NULL DEFAULT 0;
-- migration: 063_job_retry_at.sql
ALTER TABLE jobs ADD COLUMN retry_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE jobs ADD COLUMN retry_attempts INTEGER NOT NULL DEFAULT 0;
-- migration: 064_media_revision_columns.sql
-- The revision keeps gallery facets, so it moves only with the columns they count or filter on;
-- marks such as viewed and review, and background writes such as thumbnails, leave it alone.
DROP TRIGGER media_revision_update;
CREATE TRIGGER media_revision_update AFTER UPDATE OF account_id, created_at, deleted_at, duration, height, hidden, kind, model,
    origin, origin_ref, parent_id, set_id, tags, verdict, width ON media BEGIN
    INSERT INTO media_revisions VALUES (old.account_id, 1), (new.account_id, 1) ON CONFLICT DO UPDATE SET revision = revision + 1;
END;
-- migration: 065_job_waiting.sql
ALTER TABLE jobs ADD COLUMN waiting TEXT NOT NULL DEFAULT '';
-- migration: 066_job_reference_clips.sql
-- A video job's references may be clips ('video') and sounds ('audio') as well as pictures.
CREATE TABLE job_references_new (
    job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    media_id INTEGER REFERENCES media(id) ON DELETE SET NULL,
    role TEXT NOT NULL CHECK (role IN ('reference', 'start', 'end', 'video', 'audio')),
    PRIMARY KEY (job_id, position)
) WITHOUT ROWID;
INSERT INTO job_references_new SELECT job_id, position, media_id, role FROM job_references;
DROP TABLE job_references;
ALTER TABLE job_references_new RENAME TO job_references;
CREATE INDEX job_references_media ON job_references(media_id);
-- migration: 067_no_trash.sql
-- Deleting is permanent, so an upscaled copy no longer follows its image into a trash.
DROP TRIGGER media_upscale_trash;
-- migration: 068_service_holds.sql
-- An administrator's pause on a Radiance service, by the kind of job it runs (image or video).
CREATE TABLE service_holds (
    kind TEXT PRIMARY KEY
);
-- migration: 069_dream_policy_settings.sql
-- Dream Policy became the Dream plugin's settings. Studio reads stored settings before plugins
-- migrate, so the policy moves here, where its values apply from the first start after it.
CREATE TABLE IF NOT EXISTS dream_policy (
    id INTEGER PRIMARY KEY CHECK(id=1),
    image_limit INTEGER NOT NULL,
    video_limit INTEGER NOT NULL,
    unseen_limit INTEGER,
    hard_ceiling INTEGER,
    override TEXT CHECK (override IN ('', 'on', 'off')),
    image_idle_minutes INTEGER,
    image_switch_minutes INTEGER,
    video_idle_minutes INTEGER,
    version INTEGER NOT NULL DEFAULT 1
);
INSERT INTO studio_settings(key,value)
SELECT key, value FROM (
    SELECT 'plugins.dream.image-daily-limit' AS key, CAST(image_limit AS TEXT) AS value FROM dream_policy
    UNION ALL SELECT 'plugins.dream.video-daily-limit', CAST(video_limit AS TEXT) FROM dream_policy
    UNION ALL SELECT 'plugins.dream.unseen-limit', CAST(unseen_limit AS TEXT) FROM dream_policy
    UNION ALL SELECT 'plugins.dream.hard-ceiling', iif(hard_ceiling, 'true', 'false') FROM dream_policy WHERE hard_ceiling IS NOT NULL
    UNION ALL SELECT 'plugins.dream.override', json_quote(nullif(override, '')) FROM dream_policy WHERE nullif(override, '') IS NOT NULL
    UNION ALL SELECT 'plugins.dream.image-idle-minutes', CAST(image_idle_minutes AS TEXT) FROM dream_policy
    UNION ALL SELECT 'plugins.dream.image-switch-minutes', CAST(image_switch_minutes AS TEXT) FROM dream_policy
    UNION ALL SELECT 'plugins.dream.video-idle-minutes', CAST(video_idle_minutes AS TEXT) FROM dream_policy
) WHERE value IS NOT NULL
ON CONFLICT(key) DO UPDATE SET value=excluded.value, version=version+1;
DROP TABLE dream_policy;
-- migration: 070_media_listed.sql
-- The gallery lists only what is neither hidden, such as Dream's passes, nor deleted. The trailing
-- columns cover its counts, timeline and facets.
CREATE INDEX media_listed ON media (account_id, kind, created_at, id, origin, verdict, review, viewed_at, model, width, height) WHERE hidden = 0 AND (deleted_at IS NOT NULL) = 0;
-- migration: 071_people_feature.sql
-- The Characters feature is People, as the Library calls them.
UPDATE account_groups SET features=json_remove(json_set(features,'$.people',json(features->'$.characters')),'$.characters')
WHERE json_type(features,'$.characters') IS NOT NULL;
-- migration: 072_library_names.sql
-- Every spelling a media item may hold of a model or LoRA (its id, former ids, file names, pool
-- members) with the record it names and that record's name; the Library rebuilds it.
CREATE TABLE library_names (
    kind TEXT NOT NULL CHECK (kind IN ('model','lora')),
    alias TEXT NOT NULL,
    id TEXT NOT NULL,
    name TEXT NOT NULL,
    PRIMARY KEY (kind, alias)
) WITHOUT ROWID;
-- migration: 073_push_chat_reply.sql
ALTER TABLE push_preferences ADD COLUMN chat_reply INTEGER NOT NULL DEFAULT 1;
-- migration: 074_viewed_before_tracking.sql
-- Items made before Studio recorded views (when 009 added viewed_at to this database) count as
-- viewed then. Dream's hidden deck cards keep their own unviewed state.
UPDATE media SET viewed_at = (SELECT applied_at FROM schema_migrations WHERE scope = '' AND name = '009_parity.sql')
WHERE viewed_at IS NULL AND hidden = 0
    AND created_at < (SELECT applied_at FROM schema_migrations WHERE scope = '' AND name = '009_parity.sql');
-- migration: 075_one_review.sql
-- Review Prompt is one preference: Animate follows reviewFirst, so its own reviewMotion goes.
UPDATE account_preferences SET value = json_remove(value, '$.reviewMotion') WHERE value->>'$.reviewMotion' IS NOT NULL;
-- migration: 076_drop_people_feature.sql
UPDATE account_groups SET features=json_remove(features,'$.people');
UPDATE accounts SET feature_off=json_remove(feature_off,'$.people');
-- migration: 077_tidy_improve_choices.sql
-- Choices of the Improve templates that went: those that only reworded become Tidy, the rest
-- Enhance, and the previous app's uncensored pair Uncensored.
UPDATE account_preferences SET value = json_set(value, '$.enhance', CASE
    WHEN value->>'$.enhance' IN ('improve:concise', 'improve:structure') THEN 'improve:tidy'
    WHEN value->>'$.enhance' IN ('legacy:improve:nude', 'legacy:improve:uncensored') THEN 'improve:uncensored'
    ELSE 'improve:enhance' END)
WHERE value->>'$.enhance' IN ('improve:concise', 'improve:structure', 'improve:unexpected', 'improve:lettering',
    'improve:candid', 'legacy:improve:nude', 'legacy:improve:uncensored');
UPDATE jobs SET enhance = CASE
    WHEN enhance IN ('improve:concise', 'improve:structure') THEN 'improve:tidy'
    WHEN enhance IN ('legacy:improve:nude', 'legacy:improve:uncensored') THEN 'improve:uncensored'
    ELSE 'improve:enhance' END
WHERE status IN ('queued', 'failed') AND enhance IN ('improve:concise', 'improve:structure', 'improve:unexpected',
    'improve:lettering', 'improve:candid', 'legacy:improve:nude', 'legacy:improve:uncensored');
-- migration: 078_audio_media.sql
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
-- migration: 079_audio_jobs.sql
-- A job may make audio. The jobs kind CHECK is widened in place, as 078 widened media's, so the
-- table keeps its indexes and triggers.
PRAGMA writable_schema = ON;
UPDATE sqlite_schema SET sql = replace(sql, 'CHECK (kind IN (''image'', ''video'', ''upscale''))', 'CHECK (kind IN (''image'', ''video'', ''upscale'', ''audio''))')
WHERE type = 'table' AND name = 'jobs';
PRAGMA writable_schema = RESET;
CREATE TABLE schema_bump (x);
DROP TABLE schema_bump;
-- migration: 080_layout_to_width.sql
-- Layout's old full and fixed choices are Width's now; Layout starts again at Auto.
UPDATE account_preferences SET value = json_set(json_remove(value, '$.appearance.layout'), '$.appearance.width',
    value->>'$.appearance.layout')
WHERE value->>'$.appearance.layout' IN ('full', 'fixed') AND value->>'$.appearance.width' IS NULL;
UPDATE account_preferences SET value = json_remove(value, '$.appearance.layout')
WHERE value->>'$.appearance.layout' IN ('full', 'fixed');
-- migration: 081_job_reference_song.sql
-- A video job's references may include a song, its soundtrack ('song').
CREATE TABLE job_references_new (
    job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    media_id INTEGER REFERENCES media(id) ON DELETE SET NULL,
    role TEXT NOT NULL CHECK (role IN ('reference', 'start', 'end', 'video', 'audio', 'song')),
    PRIMARY KEY (job_id, position)
) WITHOUT ROWID;
INSERT INTO job_references_new SELECT job_id, position, media_id, role FROM job_references;
DROP TABLE job_references;
ALTER TABLE job_references_new RENAME TO job_references;
CREATE INDEX job_references_media ON job_references(media_id);
-- migration: 082_session_idle.sql
-- Sessions end a week after their last use; existing ones end within a week unless used.
UPDATE sessions SET expires_at = min(expires_at, unixepoch() + 604800);
-- migration: 083_media_referencing.sql
-- Finds the imports that took an item as a reference without reading every item's settings.
CREATE INDEX IF NOT EXISTS media_referencing ON media(account_id) WHERE job_id IS NULL AND settings ->> '$.references' IS NOT NULL;
-- migration: 084_lora_fits.sql
-- What Radiance's /v1/loras/validate said of adapters on a model, kept across restarts. stamp is
-- Radiance's build and the model's card as it answered; an answer under another stamp is stale.
CREATE TABLE IF NOT EXISTS lora_fits (
  model TEXT NOT NULL,
  loras TEXT NOT NULL,
  stamp TEXT NOT NULL,
  fits INTEGER NOT NULL,
  PRIMARY KEY (model, loras)
);
-- migration: 085_problem_reports.sql
-- User-submitted interface and behaviour problem reports kept for administrator triage.
CREATE TABLE IF NOT EXISTS problem_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  screen TEXT NOT NULL DEFAULT '',
  route TEXT NOT NULL DEFAULT '',
  build TEXT NOT NULL DEFAULT '',
  device TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL,
  target TEXT NOT NULL DEFAULT '',
  batch_id TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS problem_reports_created ON problem_reports(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS problem_reports_account ON problem_reports(account_id);
-- migration: 086_model_performance.sql
-- How each finished request ran. Unknown measurements are NULL; old samples are pruned.
CREATE TABLE IF NOT EXISTS model_samples (
    id INTEGER PRIMARY KEY,
    model TEXT NOT NULL,
    provider TEXT NOT NULL,
    kind TEXT NOT NULL,
    duration_ms INTEGER NOT NULL,
    ttft_ms REAL,
    prompt_tokens INTEGER,
    output_tokens INTEGER,
    prefill_tps REAL,
    decode_tps REAL,
    load_ms REAL,
    succeeded INTEGER NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS model_samples_created ON model_samples(created_at);

CREATE TABLE IF NOT EXISTS benchmarks (
    id INTEGER PRIMARY KEY,
    suite TEXT NOT NULL,
    model TEXT NOT NULL,
    provider TEXT NOT NULL,
    version TEXT NOT NULL,
    reasoning TEXT NOT NULL,
    score REAL,
    metrics TEXT NOT NULL,
    tasks TEXT NOT NULL,
    details TEXT NOT NULL,
    ran_at INTEGER NOT NULL
);
-- migration: 087_media_benchmarks.sql
-- A benchmark result keeps what it was measured on, such as "2 cards" or "Text to video".
CREATE TABLE benchmarks_new (
    id INTEGER PRIMARY KEY,
    suite TEXT NOT NULL,
    model TEXT NOT NULL,
    provider TEXT NOT NULL,
    version TEXT NOT NULL,
    reasoning TEXT NOT NULL,
    setup TEXT NOT NULL DEFAULT '',
    score REAL,
    metrics TEXT NOT NULL,
    tasks TEXT NOT NULL,
    details TEXT NOT NULL,
    ran_at INTEGER NOT NULL
);
INSERT INTO benchmarks_new(id,suite,model,provider,version,reasoning,score,metrics,tasks,details,ran_at)
    SELECT id,suite,model,provider,version,reasoning,score,metrics,tasks,details,ran_at FROM benchmarks;
DROP TABLE benchmarks;
ALTER TABLE benchmarks_new RENAME TO benchmarks;
-- migration: 088_set_pinned.sql
ALTER TABLE sets ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
-- migration: 089_jobs_started.sql
CREATE INDEX jobs_account_started ON jobs(account_id, started_at);
-- migration: 090_job_error_detail.sql
ALTER TABLE jobs ADD COLUMN error_detail TEXT NOT NULL DEFAULT '';
-- migration: 091_jobs_enhance_skipped.sql
ALTER TABLE jobs ADD COLUMN enhance_skipped INTEGER NOT NULL DEFAULT 0;
-- migration: 092_job_upscale_choice.sql
ALTER TABLE jobs ADD COLUMN upscale_model TEXT NOT NULL DEFAULT '';
ALTER TABLE jobs ADD COLUMN upscale_size TEXT NOT NULL DEFAULT '';
-- migration: 093_view_days.sql
-- A saved view's date range is its length in days, not the moment it started when saved.
UPDATE gallery_views SET filters = json_remove(json_set(filters, '$.days',
    CASE WHEN unixepoch() * 1000 - (filters ->> '$.from') <= 129600000 THEN 1
         WHEN unixepoch() * 1000 - (filters ->> '$.from') <= 691200000 THEN 7
         WHEN unixepoch() * 1000 - (filters ->> '$.from') <= 2678400000 THEN 30
         ELSE 365 END), '$.from')
WHERE filters ->> '$.from' IS NOT NULL;
-- migration: 094_media_frame_rate.sql
-- A video's frames a second, kept from the first time its file is probed.
ALTER TABLE media ADD COLUMN frame_rate REAL NOT NULL DEFAULT 0;
-- migration: 095_media_plays.sql
-- Whether a video plays everywhere as it is, kept from the first time its file is probed, so
-- making display copies probes it once rather than at every start.
ALTER TABLE media ADD COLUMN plays INTEGER NOT NULL DEFAULT 0 CHECK (plays IN (0, 1));
-- migration: 096_session_user_agent.sql
-- A session keeps the browser's user agent from sign-in, which Settings names the device by.
ALTER TABLE sessions ADD COLUMN user_agent TEXT NOT NULL DEFAULT '';
-- migration: 097_display_settings.sql
-- Display settings: True Black becomes the Black colour scheme, the theme owns its corners and
-- Relaxed animations run as Standard, the unset default.
UPDATE account_preferences SET value=json_set(value,'$.appearance.colourScheme','black')
  WHERE value->>'$.appearance.trueBlack' AND value->>'$.appearance.colourScheme'='dark';
UPDATE account_preferences SET value=json_remove(value,'$.appearance.motion')
  WHERE value->>'$.appearance.motion'='relaxed';
UPDATE account_preferences SET value=json_remove(value,'$.appearance.corners','$.appearance.trueBlack')
  WHERE json_type(value,'$.appearance') IS NOT NULL;
-- migration: 098_drop_problem_reports.sql
DROP TABLE IF EXISTS problem_reports;
-- migration: 099_cut_settings.sql
-- Dream's three idle delays became one, the longest stored. The hard ceiling is always on, and
-- the settings Settings no longer shows are set in studio.yaml alone.
INSERT INTO studio_settings(key,value)
SELECT 'plugins.dream.idle-minutes', CAST(max(CAST(value AS INTEGER)) AS TEXT) FROM studio_settings
WHERE key IN ('plugins.dream.image-idle-minutes','plugins.dream.image-switch-minutes','plugins.dream.video-idle-minutes')
HAVING count(*)>0;
DELETE FROM studio_settings WHERE key IN (
    'assistant.fallback-model',
    'auth.password-sign-in',
    'background.captions',
    'background.dream-proposals',
    'background.dream-reviews',
    'background.embeddings',
    'background.idle-minutes',
    'background.max-per-minute',
    'background.titles',
    'generation.audio-runs',
    'generation.cloud-runs',
    'generation.pause-after-failures',
    'generation.pause-minutes',
    'generation.retry-attempts',
    'generation.retry-delay-seconds',
    'generation.upscale-runs',
    'plugins.civitai.url',
    'plugins.dream.hard-ceiling',
    'plugins.dream.image-idle-minutes',
    'plugins.dream.image-switch-minutes',
    'plugins.dream.video-idle-minutes',
    'plugins.reddit.redlib-link-url'
);
-- migration: 100_work_edit_model.sql
-- Studio no longer keeps a default edit model: the Edit menu's own choice, else one that suits the image.
UPDATE studio_settings SET value = json_remove(value, '$.editModel') WHERE key = 'work';
-- migration: 101_job_result_title.sql
ALTER TABLE jobs ADD COLUMN result_title TEXT NOT NULL DEFAULT '';
-- migration: 102_dream_placement.sql
-- Where Dream makes its images and videos moved from Settings › Models' defaults to the Dream
-- plugin's settings, which default to Radiance.
INSERT OR IGNORE INTO studio_settings(key,value)
SELECT 'plugins.dream.images', '"cloud"' FROM studio_settings WHERE key = 'work' AND value->>'$.dreamImageProvider' = 'cloud';
INSERT OR IGNORE INTO studio_settings(key,value)
SELECT 'plugins.dream.videos', '"cloud"' FROM studio_settings WHERE key = 'work' AND value->>'$.dreamVideoProvider' = 'cloud';
UPDATE studio_settings SET value = json_remove(value, '$.dreamImageProvider', '$.dreamVideoProvider') WHERE key = 'work';
-- migration: 103_compared_media_archived.sql
-- The Compare plugin replaces this empty view with its own once enabled.
DROP VIEW compared_media;
CREATE VIEW compared_media(media_id, job_id, comparison_id, archived) AS SELECT NULL, NULL, NULL, NULL WHERE 0;
-- migration: 104_dream_models.sql
-- Dream's cloud model lists joined its image and video model lists, Radiance's models first.
INSERT INTO studio_settings(key,value)
SELECT 'plugins.dream.' || kind || '-models', (SELECT json_group_array(value) FROM (
    SELECT value FROM json_each(coalesce((SELECT value FROM studio_settings WHERE key='plugins.dream.' || kind || '-models'),'[]'))
    UNION ALL SELECT value FROM json_each(cloud.value)))
FROM (SELECT 'image' AS kind UNION ALL SELECT 'video') JOIN studio_settings cloud ON cloud.key='plugins.dream.cloud-' || kind || '-models'
WHERE true
ON CONFLICT(key) DO UPDATE SET value=excluded.value,version=version+1;
DELETE FROM studio_settings WHERE key IN ('plugins.dream.cloud-image-models','plugins.dream.cloud-video-models');
-- Dream's writer model lost its default: unset, the While You're Away model writes. A Studio
-- already in use keeps the writer it had.
INSERT OR IGNORE INTO studio_settings(key,value)
SELECT 'plugins.dream.writer-model','"cloud/deepseek-flash-uncensored"' WHERE EXISTS (SELECT 1 FROM accounts);
-- migration: 105_sessions_never_expire.sql
-- Sessions last until the person signs out: the column holds when each was last used instead of
-- when it ends. One already past its end stays ended.
DELETE FROM sessions WHERE expires_at <= unixepoch();
ALTER TABLE sessions RENAME COLUMN expires_at TO used_at;
UPDATE sessions SET used_at = min(used_at - 604800, unixepoch());
-- migration: 106_sessions_expiry_index.sql
-- Nothing reads sessions by when they end now that none does.
DROP INDEX IF EXISTS sessions_expiry;
-- migration: 107_prompt_kinds.sql
-- Images, videos and audio each keep their own Recent: a prompt has a row for every kind it ran
-- as, with that kind's own pin and use count.
DROP TRIGGER prompt_history_job;
DROP INDEX prompt_text;
ALTER TABLE prompt_history RENAME TO old_prompt_history;
CREATE TABLE prompt_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    field TEXT NOT NULL,
    prompt TEXT NOT NULL,
    model TEXT NOT NULL,
    kind TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    pinned INTEGER NOT NULL DEFAULT 0,
    uses INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX prompt_text ON prompt_history(account_id,field,kind,lower(trim(prompt)));
-- What each kind's runs used; the bare model is the newest run's, as max() picks its row.
CREATE TABLE prompt_runs AS
    SELECT account_id,'prompt' AS field,kind,lower(trim(prompt)) AS text,model,max(created_at) AS updated_at,count(*) AS uses
    FROM jobs WHERE kind IN ('image','video','audio') AND coalesce((SELECT staged FROM sets WHERE id = jobs.set_id), 0) = 0
    GROUP BY account_id,kind,lower(trim(prompt))
    UNION ALL
    SELECT account_id,'negative',kind,lower(trim(negative_prompt)),model,max(created_at),count(*)
    FROM jobs WHERE kind IN ('image','video','audio') AND coalesce((SELECT staged FROM sets WHERE id = jobs.set_id), 0) = 0
    GROUP BY account_id,kind,lower(trim(negative_prompt));
CREATE INDEX prompt_runs_text ON prompt_runs(account_id,field,text);
-- A prompt moves to every kind that ran it, keeping its pin in each.
INSERT INTO prompt_history(account_id,field,prompt,model,kind,updated_at,pinned,uses)
    SELECT o.account_id,o.field,o.prompt,r.model,r.kind,r.updated_at,o.pinned,r.uses
    FROM old_prompt_history o JOIN prompt_runs r
        ON r.account_id = o.account_id AND r.field = o.field AND r.text = lower(trim(o.prompt))
    ORDER BY r.updated_at,o.id;
-- One whose runs are gone, or that was pinned unsent, keeps its kind, else joins the images.
INSERT INTO prompt_history(account_id,field,prompt,model,kind,updated_at,pinned,uses)
    SELECT account_id,field,prompt,model,CASE WHEN kind IN ('video','audio') THEN kind ELSE 'image' END,updated_at,pinned,uses
    FROM old_prompt_history o WHERE NOT EXISTS (SELECT 1 FROM prompt_runs r
        WHERE r.account_id = o.account_id AND r.field = o.field AND r.text = lower(trim(o.prompt)))
    ORDER BY updated_at,id;
DROP TABLE prompt_runs;
DROP TABLE old_prompt_history;
CREATE INDEX prompt_recent ON prompt_history(account_id,field,kind,pinned DESC,updated_at DESC,id DESC);
-- Dream's staged work isn't the person's prompt, so it stays out of their history.
CREATE TRIGGER prompt_history_job AFTER INSERT ON jobs
WHEN coalesce((SELECT staged FROM sets WHERE id = new.set_id), 0) = 0
    AND coalesce((SELECT value->>'promptHistory' FROM account_preferences WHERE account_id=new.account_id),1)=1
BEGIN
    INSERT INTO prompt_history(account_id,field,prompt,model,kind,updated_at,uses)
    SELECT new.account_id,field,trim(text),new.model,new.kind,new.created_at,1 FROM (
        SELECT 'prompt' AS field,new.prompt AS text
        UNION ALL
        SELECT 'negative',new.negative_prompt
    ) WHERE length(trim(text)) BETWEEN 1 AND 16384
    ON CONFLICT(account_id,field,kind,lower(trim(prompt))) DO UPDATE SET prompt=excluded.prompt,model=excluded.model,
        updated_at=excluded.updated_at,uses=uses+1;
    DELETE FROM prompt_history WHERE id IN (
       SELECT id FROM prompt_history WHERE account_id=new.account_id AND pinned=0
       ORDER BY updated_at DESC,id DESC LIMIT -1 OFFSET 500);
END;
-- migration: 108_job_retry_of.sql
-- A job run again names the job it first was, so what follows that job follows its retries.
ALTER TABLE jobs ADD COLUMN retry_of INTEGER;
CREATE INDEX jobs_retry_of ON jobs(retry_of) WHERE retry_of IS NOT NULL;
-- migration: 109_media_listed_columns.sql
-- The planner counts an index as covering only when it holds every column a query names, even
-- those its own WHERE settles. Without hidden and deleted_at it read the whole table for every
-- count, timeline and facet instead.
DROP INDEX media_listed;
CREATE INDEX media_listed ON media (account_id, kind, created_at, id, origin, verdict, review, viewed_at, model, width, height, hidden, deleted_at) WHERE hidden = 0 AND (deleted_at IS NOT NULL) = 0;
-- migration: 110_set_notes.sql
ALTER TABLE sets ADD COLUMN notes TEXT NOT NULL DEFAULT '';
-- migration: 111_newest_of_run_and_chat.sql
-- Counting runs and chats asks, for each listed item, whether its run or chat holds a newer one.
-- These hold all that asks, so it is answered from the index: before, each item read its own row
-- for its run and then a newer member's row, and an item in a chat read every row before its own.
DROP INDEX media_set;
CREATE INDEX media_set ON media (set_id, created_at, id, kind, hidden, deleted_at, verdict, review) WHERE set_id IS NOT NULL;
DROP INDEX media_origin_ref;
CREATE INDEX media_origin_ref ON media (account_id, origin_ref, created_at, id, kind, origin, hidden, deleted_at, verdict, review) WHERE origin_ref <> '';
DROP INDEX media_listed;
CREATE INDEX media_listed ON media (account_id, kind, created_at, id, origin, verdict, review, viewed_at, model, width, height, hidden, deleted_at, set_id) WHERE hidden = 0 AND (deleted_at IS NOT NULL) = 0;
-- migration: 112_media_search_vocab.sql
-- The words the gallery's search index holds, for finding the one a misspelt search word meant.
CREATE VIRTUAL TABLE media_search_vocab USING fts5vocab(media_search, row);
-- migration: 113_characters.sql
-- A person kept the same across runs: their appearance in words and up to three pictures.
CREATE TABLE characters (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    name TEXT NOT NULL COLLATE NOCASE,
    appearance TEXT NOT NULL,
    face INTEGER REFERENCES media(id) ON DELETE SET NULL,
    body INTEGER REFERENCES media(id) ON DELETE SET NULL,
    scene INTEGER REFERENCES media(id) ON DELETE SET NULL,
    UNIQUE(account_id, name)
);
-- Deleting an item finds the characters it pictures without reading them all.
CREATE INDEX characters_face ON characters(face) WHERE face IS NOT NULL;
CREATE INDEX characters_body ON characters(body) WHERE body IS NOT NULL;
CREATE INDEX characters_scene ON characters(scene) WHERE scene IS NOT NULL;
-- migration: 114_tile_show.sql
-- Gallery captions were on or off; now they show always, on hover (the old off) or never.
UPDATE account_preferences SET value = CASE json_type(value, '$.tileCaptions')
    WHEN 'true' THEN json_set(value, '$.tileCaptions', 'always')
    ELSE json_remove(value, '$.tileCaptions')
  END
WHERE json_type(value, '$.tileCaptions') IN ('true', 'false');
-- migration: 115_sample_cached_tokens.sql
-- The prompt tokens a provider's prefix cache held.
ALTER TABLE model_samples ADD COLUMN cached_tokens INTEGER;
-- migration: 116_cloud_quota.sql
-- Studio's daily cloud limit and Dream's separate model lists and placement are gone: Dream has one
-- list of models, and the provider's quota holds cloud work.
DELETE FROM studio_settings WHERE key IN ('plugins.cloud.daily-limit','plugins.dream.image-models','plugins.dream.video-models',
    'plugins.dream.images','plugins.dream.videos');
-- migration: 117_job_lane.sql
ALTER TABLE jobs ADD COLUMN lane INTEGER;

-- Places become steps of 1024 in each account's line, so a move renumbers between them; new work
-- without a place follows at id*1024.
UPDATE jobs SET queue_position = ranked.n * 1024
FROM (SELECT id, row_number() OVER (PARTITION BY account_id ORDER BY
    (origin='dream')*8 + (kind='video')*4 + CASE WHEN origin='composer' AND origin_ref<>'' THEN 1
        WHEN origin IN ('chat','mcp') THEN 2 WHEN origin='dream' THEN 3 ELSE 0 END,
    queue_position, id) AS n FROM jobs WHERE status='queued') AS ranked
WHERE jobs.id = ranked.id;
-- migration: 118_job_speed.sql
-- How a job shares Radiance's cards, chosen for its run: '' leaves it to radiance.gpu-use.
ALTER TABLE jobs ADD COLUMN speed TEXT NOT NULL DEFAULT '';
-- migration: 119_setting_names.sql
-- Settings that differ only by kind lead with what they set, so they sort together.
UPDATE studio_settings SET key = 'plugins.dream.daily-limit-images' WHERE key = 'plugins.dream.image-daily-limit';
UPDATE studio_settings SET key = 'plugins.dream.daily-limit-videos' WHERE key = 'plugins.dream.video-daily-limit';
-- migration: 120_enhance_add_ons.sql
-- The Enhance add-ons a job runs with, as a JSON list; NULL follows the model's guide alone.
ALTER TABLE jobs ADD COLUMN enhance_add_ons TEXT;
-- Fix Issues and Uncensored stop being levels: an account that chose one keeps it as an add-on.
UPDATE account_preferences SET value = json_set(value, '$.enhance', 'off', '$.enhanceAddOns', json_array('guides', value->>'$.enhance'))
WHERE value->>'$.enhance' IN ('improve:fix', 'improve:uncensored');
-- migration: 121_uploads_view.sql
-- A saved Uploads view says so itself, so its origins can narrow it.
UPDATE gallery_views SET filters = json_remove(json_set(filters, '$.uploads', json('true')), '$.origins')
WHERE json_array_length(filters, '$.origins') = 2 AND EXISTS (SELECT 1 FROM json_each(filters, '$.origins') WHERE value = 'upload')
    AND EXISTS (SELECT 1 FROM json_each(filters, '$.origins') WHERE value = 'share');
-- migration: 122_job_indexes.sql
-- When anyone's own work last changed, read without walking Dream's jobs.
CREATE INDEX jobs_own_updated ON jobs(updated_at) WHERE origin<>'dream';
-- Nothing reads trashed media since 067_no_trash.
DROP INDEX media_trash;
-- migration: 123_untitled_media.sql
-- Marks every item without a title for Studio to title when it starts, as it titles new ones.
UPDATE media SET title_auto = 1 WHERE title = '';
-- migration: 125_setup.sql
-- A Studio already in use never shows its first administrator the setup steps.
INSERT INTO studio_settings(key,value) SELECT 'setup','true' WHERE EXISTS(SELECT 1 FROM accounts);
-- migration: 126_character_cards.sql
-- A character's other reference pictures: a three-quarter view and a sheet of expressions.
ALTER TABLE characters ADD COLUMN angle INTEGER REFERENCES media(id) ON DELETE SET NULL;
ALTER TABLE characters ADD COLUMN expressions INTEGER REFERENCES media(id) ON DELETE SET NULL;
CREATE INDEX characters_angle ON characters(angle) WHERE angle IS NOT NULL;
CREATE INDEX characters_expressions ON characters(expressions) WHERE expressions IS NOT NULL;
-- migration: 127_media_verdict_teaches.sql
-- Whether a media verdict teaches Taste (Dream likes when Dream taste is off stay out of Taste).
ALTER TABLE media_verdicts ADD COLUMN teaches INTEGER NOT NULL DEFAULT 1;
-- migration: 128_job_indexes.sql
-- Open jobs, recent usage scans, and per-model timing history.
CREATE INDEX IF NOT EXISTS jobs_open ON jobs(account_id, status) WHERE status IN ('queued', 'running', 'cancelling');
CREATE INDEX IF NOT EXISTS jobs_created ON jobs(created_at);
CREATE INDEX IF NOT EXISTS jobs_timings ON jobs(account_id, kind, provider, model, created_at DESC) WHERE status = 'done';
-- migration: 129_jobs_account_started.sql
DROP INDEX IF EXISTS jobs_account_started;
CREATE INDEX IF NOT EXISTS jobs_account_started ON jobs(account_id, started_at) WHERE started_at IS NOT NULL;
-- migration: 130_sample_first_answer.sql
-- Time to the first visible answer token after reasoning, in milliseconds.
ALTER TABLE model_samples ADD COLUMN first_answer_ms REAL;
-- migration: 131_gallery_perf_indexes.sql
-- Cover the gallery's facet columns (duration, parent_id, job_id) so /api/gallery/filters
-- scans media_listed without touching media table rows.
DROP INDEX media_listed;
CREATE INDEX media_listed ON media (account_id, kind, created_at, id, origin, verdict, review, viewed_at, model, width, height, hidden, deleted_at, set_id, duration, parent_id, job_id) WHERE hidden = 0 AND (deleted_at IS NOT NULL) = 0;
