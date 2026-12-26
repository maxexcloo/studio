CREATE TABLE accounts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    subject TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('administrator','user')),
    group_id TEXT REFERENCES account_groups(id),
    disabled INTEGER NOT NULL DEFAULT 0,
    deleted INTEGER NOT NULL DEFAULT 0,
    feature_off TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(feature_off)),
    password_hash TEXT
);
CREATE INDEX accounts_group ON accounts(group_id);

CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    used_at INTEGER NOT NULL,
    public_id TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL DEFAULT 0,
    user_agent TEXT NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX session_public_id ON sessions(public_id);
CREATE INDEX sessions_account ON sessions(account_id,used_at DESC);

CREATE TABLE media (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('image', 'video', 'audio')),
    path TEXT NOT NULL,
    width INTEGER NOT NULL,
    height INTEGER NOT NULL,
    duration REAL NOT NULL,
    mime TEXT NOT NULL,
    prompt TEXT NOT NULL,
    model TEXT NOT NULL,
    parent_id INTEGER REFERENCES media(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL,
    deleted_at INTEGER,
    title TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    hidden INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0,1)),
    viewed_at INTEGER,
    review TEXT NOT NULL DEFAULT 'pending',
    bytes INTEGER,
    caption TEXT NOT NULL DEFAULT '',
    tags TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(tags) AND json_type(tags) = 'array'),
    described TEXT NOT NULL DEFAULT '',
    title_auto INTEGER NOT NULL DEFAULT 0 CHECK (title_auto IN (0, 1)),
    origin_detail TEXT NOT NULL DEFAULT '',
    upscale_id INTEGER REFERENCES media(id) ON DELETE SET NULL,
    origin TEXT NOT NULL DEFAULT 'composer'
    CHECK (origin IN ('composer','chat','mcp','dream','compare','upload','share','import','civitai','reddit')),
    origin_ref TEXT NOT NULL DEFAULT '',
    action TEXT NOT NULL DEFAULT ''
    CHECK (action IN ('','edit','recreate','animate','extend','upscale','frame','video-edit')),
    job_id INTEGER REFERENCES jobs(id) ON DELETE SET NULL,
    embedded INTEGER NOT NULL DEFAULT 0 CHECK (embedded IN (0, 1)),
    issue TEXT NOT NULL DEFAULT '',
    thumbhash TEXT NOT NULL DEFAULT '',
    settings TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(settings) AND json_type(settings) = 'object'),
    fallback TEXT NOT NULL DEFAULT '',
    source_metadata TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(source_metadata) AND json_type(source_metadata) = 'object'),
    set_id INTEGER REFERENCES sets(id) ON DELETE SET NULL,
    verdict TEXT NOT NULL DEFAULT 'neutral' CHECK (verdict IN ('star','hide','neutral')),
    frame_rate REAL NOT NULL DEFAULT 0,
    plays INTEGER NOT NULL DEFAULT 0 CHECK (plays IN (0, 1))
);
CREATE INDEX media_account_id ON media (account_id, id DESC);
CREATE INDEX media_path ON media (path);
CREATE INDEX media_gallery ON media (account_id, (deleted_at IS NOT NULL), created_at, id);
CREATE INDEX media_parent ON media (account_id, parent_id);
CREATE INDEX media_unmeasured ON media(id) WHERE bytes IS NULL;
CREATE INDEX media_undescribed ON media(id) WHERE described = '' AND hidden = 0 AND deleted_at IS NULL;
CREATE INDEX media_job ON media(job_id);
CREATE INDEX media_parent_id ON media(parent_id);
CREATE INDEX media_upscale ON media(upscale_id);
CREATE INDEX media_unembedded ON media(id) WHERE embedded = 0 AND deleted_at IS NULL AND (hidden = 0 OR set_id IS NOT NULL);
CREATE INDEX media_referencing ON media(account_id) WHERE job_id IS NULL AND settings ->> '$.references' IS NOT NULL;
CREATE INDEX media_set ON media (set_id, created_at, id, kind, hidden, deleted_at, verdict, review) WHERE set_id IS NOT NULL;
CREATE INDEX media_origin_ref ON media (account_id, origin_ref, created_at, id, kind, origin, hidden, deleted_at, verdict, review) WHERE origin_ref <> '';
CREATE INDEX media_listed ON media (account_id, kind, created_at, id, origin, verdict, review, viewed_at, model, width, height, hidden, deleted_at, set_id, duration, parent_id, job_id) WHERE hidden = 0 AND (deleted_at IS NOT NULL) = 0;

CREATE TABLE media_garbage (
    path TEXT PRIMARY KEY
);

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
    created_at INTEGER NOT NULL,
    salt TEXT NOT NULL DEFAULT ''
);
CREATE INDEX media_shares_item ON media_shares(media_id);

CREATE TABLE account_groups (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    models TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(models)),
    all_models INTEGER NOT NULL DEFAULT 0,
    features TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(features))
);

CREATE TABLE account_defaults (
    id INTEGER PRIMARY KEY CHECK (id=1),
    group_id TEXT NOT NULL REFERENCES account_groups(id)
);

CREATE TABLE restricted_models (
    model TEXT PRIMARY KEY
);

CREATE TABLE media_ingests (
    source_key TEXT PRIMARY KEY,
    media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE
);
CREATE INDEX media_ingests_media ON media_ingests(media_id);

CREATE TABLE media_verdicts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    previous TEXT NOT NULL,
    created_at INTEGER NOT NULL DEFAULT 0,
    teaches INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX media_verdicts_item ON media_verdicts(media_id,id DESC);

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
    dream_paused INTEGER NOT NULL,
    unread INTEGER NOT NULL DEFAULT 0,
    chat_reply INTEGER NOT NULL DEFAULT 1
);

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
CREATE INDEX gallery_collection_media_media ON gallery_collection_media(media_id);

CREATE TABLE reference_assets (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY(account_id,media_id)
);
CREATE INDEX reference_assets_media ON reference_assets(media_id);

CREATE TABLE account_preferences (
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    value TEXT NOT NULL CHECK(json_valid(value) AND json_type(value)='object')
);

CREATE TABLE queue_controls (
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    paused INTEGER NOT NULL
);

CREATE TABLE queue_group_holds (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    group_id INTEGER NOT NULL,
    PRIMARY KEY(account_id, group_id)
);

CREATE TABLE queue_hold (
    id INTEGER PRIMARY KEY CHECK(id = 1)
);

CREATE TABLE studio_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL CHECK (json_valid(value)),
    version INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE media_tags (
    media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    account_id INTEGER NOT NULL,
    tag TEXT NOT NULL,
    PRIMARY KEY (media_id, tag)
);
CREATE INDEX media_tags_account ON media_tags(account_id, tag);

CREATE TABLE media_vectors (
    media_id INTEGER PRIMARY KEY REFERENCES media(id) ON DELETE CASCADE,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    model TEXT NOT NULL,
    vector BLOB NOT NULL
);
CREATE INDEX media_vectors_account ON media_vectors(account_id, model);

CREATE TABLE gallery_retries (
    media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    task TEXT NOT NULL CHECK (task IN ('describe', 'embed')),
    attempts INTEGER NOT NULL,
    due INTEGER NOT NULL,
    PRIMARY KEY (media_id, task)
);

CREATE TABLE media_loras (
    media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    account_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    PRIMARY KEY (media_id, name)
);
CREATE INDEX media_loras_account ON media_loras(account_id, name);

CREATE VIRTUAL TABLE media_search USING fts5(
    prompt,
    title,
    notes,
    caption,
    content='media',
    content_rowid='id'
);

CREATE TABLE model_capabilities (
    model TEXT PRIMARY KEY,
    card TEXT CHECK (json_valid(card)),
    fallback_kind TEXT,
    family TEXT
) WITHOUT ROWID;

CREATE TABLE media_revisions (
    account_id INTEGER PRIMARY KEY,
    revision INTEGER NOT NULL
);

CREATE TABLE jobs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('image', 'video', 'upscale', 'audio')),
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
    queue_position INTEGER NOT NULL DEFAULT 0,
    archived_at INTEGER,
    linked INTEGER NOT NULL DEFAULT 0,
    started_at INTEGER,
    group_id INTEGER,
    origin_detail TEXT NOT NULL DEFAULT '',
    origin TEXT NOT NULL DEFAULT 'composer'
        CHECK (origin IN ('composer','chat','mcp','dream','compare','upload','share','import','civitai','reddit')),
    origin_ref TEXT NOT NULL DEFAULT '',
    action TEXT NOT NULL DEFAULT ''
        CHECK (action IN ('','edit','recreate','animate','extend','upscale','frame','video-edit')),
    resubmitted INTEGER NOT NULL DEFAULT 0,
    fallback TEXT NOT NULL DEFAULT '',
    lora_triggers TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(lora_triggers)),
    upscale_after INTEGER NOT NULL DEFAULT 0 CHECK (upscale_after IN (0, 1)),
    enhance TEXT NOT NULL DEFAULT '',
    prompt TEXT NOT NULL DEFAULT '',
    negative_prompt TEXT NOT NULL DEFAULT '',
    size TEXT NOT NULL DEFAULT '',
    aspect_ratio TEXT NOT NULL DEFAULT '',
    seconds TEXT NOT NULL DEFAULT '',
    seed INTEGER,
    steps INTEGER,
    count INTEGER,
    loras TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(loras)),
    set_id INTEGER REFERENCES sets(id) ON DELETE SET NULL,
    temporary INTEGER NOT NULL DEFAULT 0,
    retry_at INTEGER NOT NULL DEFAULT 0,
    retry_attempts INTEGER NOT NULL DEFAULT 0,
    waiting TEXT NOT NULL DEFAULT '',
    error_detail TEXT NOT NULL DEFAULT '',
    enhance_skipped INTEGER NOT NULL DEFAULT 0,
    upscale_model TEXT NOT NULL DEFAULT '',
    upscale_size TEXT NOT NULL DEFAULT '',
    result_title TEXT NOT NULL DEFAULT '',
    retry_of INTEGER,
    lane INTEGER,
    speed TEXT NOT NULL DEFAULT '',
    enhance_add_ons TEXT
);
CREATE INDEX jobs_account_id ON jobs (account_id, id DESC);
CREATE INDEX jobs_account_time ON jobs(account_id,created_at DESC);
CREATE INDEX jobs_group ON jobs(account_id, coalesce(group_id, id));
CREATE INDEX jobs_parent ON jobs(parent_id);
CREATE INDEX jobs_status ON jobs(status, account_id);
CREATE INDEX jobs_updated ON jobs(updated_at);
CREATE INDEX jobs_set ON jobs(set_id) WHERE set_id IS NOT NULL;
CREATE INDEX jobs_retry_of ON jobs(retry_of) WHERE retry_of IS NOT NULL;
CREATE INDEX jobs_own_updated ON jobs(updated_at) WHERE origin<>'dream';
CREATE INDEX jobs_open ON jobs(account_id, status) WHERE status IN ('queued', 'running', 'cancelling');
CREATE INDEX jobs_created ON jobs(created_at);
CREATE INDEX jobs_timings ON jobs(account_id, kind, provider, model, created_at DESC) WHERE status = 'done';
CREATE INDEX jobs_account_started ON jobs(account_id, started_at) WHERE started_at IS NOT NULL;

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
    first_id INTEGER,
    pinned INTEGER NOT NULL DEFAULT 0,
    notes TEXT NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX sets_named ON sets(account_id, origin, origin_ref) WHERE origin_ref <> '';
CREATE INDEX sets_listed ON sets(account_id, latest) WHERE members > 0;

CREATE TABLE service_holds (
    kind TEXT PRIMARY KEY
);

CREATE TABLE library_names (
    kind TEXT NOT NULL CHECK (kind IN ('model','lora')),
    alias TEXT NOT NULL,
    id TEXT NOT NULL,
    name TEXT NOT NULL,
    PRIMARY KEY (kind, alias)
) WITHOUT ROWID;

CREATE TABLE job_references (
    job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    media_id INTEGER REFERENCES media(id) ON DELETE SET NULL,
    role TEXT NOT NULL CHECK (role IN ('reference', 'start', 'end', 'video', 'audio', 'song')),
    PRIMARY KEY (job_id, position)
) WITHOUT ROWID;
CREATE INDEX job_references_media ON job_references(media_id);

CREATE TABLE lora_fits (
  model TEXT NOT NULL,
  loras TEXT NOT NULL,
  stamp TEXT NOT NULL,
  fits INTEGER NOT NULL,
  PRIMARY KEY (model, loras)
);

CREATE TABLE model_samples (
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
    created_at INTEGER NOT NULL,
    cached_tokens INTEGER,
    first_answer_ms REAL
);
CREATE INDEX model_samples_created ON model_samples(created_at);

CREATE TABLE benchmarks (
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
CREATE INDEX prompt_recent ON prompt_history(account_id,field,kind,pinned DESC,updated_at DESC,id DESC);

CREATE VIRTUAL TABLE media_search_vocab USING fts5vocab(media_search, row);

CREATE TABLE characters (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    name TEXT NOT NULL COLLATE NOCASE,
    appearance TEXT NOT NULL,
    face INTEGER REFERENCES media(id) ON DELETE SET NULL,
    body INTEGER REFERENCES media(id) ON DELETE SET NULL,
    scene INTEGER REFERENCES media(id) ON DELETE SET NULL,
    angle INTEGER REFERENCES media(id) ON DELETE SET NULL,
    expressions INTEGER REFERENCES media(id) ON DELETE SET NULL,
    UNIQUE(account_id, name)
);
CREATE INDEX characters_face ON characters(face) WHERE face IS NOT NULL;
CREATE INDEX characters_body ON characters(body) WHERE body IS NOT NULL;
CREATE INDEX characters_scene ON characters(scene) WHERE scene IS NOT NULL;
CREATE INDEX characters_angle ON characters(angle) WHERE angle IS NOT NULL;
CREATE INDEX characters_expressions ON characters(expressions) WHERE expressions IS NOT NULL;

-- The Compare plugin replaces this empty view with its own.
CREATE VIEW compared_media(media_id, job_id, comparison_id, archived) AS SELECT NULL, NULL, NULL, NULL WHERE 0;

CREATE TRIGGER media_vectors_owner AFTER UPDATE OF account_id ON media BEGIN
    UPDATE media_vectors SET account_id = new.account_id WHERE media_id = new.id;
END;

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

CREATE TRIGGER media_revision_insert AFTER INSERT ON media BEGIN
    INSERT INTO media_revisions VALUES (new.account_id, 1) ON CONFLICT DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER media_revision_delete AFTER DELETE ON media BEGIN
    INSERT INTO media_revisions VALUES (old.account_id, 1) ON CONFLICT DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER media_tags_insert AFTER INSERT ON media BEGIN
    INSERT INTO media_tags SELECT new.id, new.account_id, value FROM json_each(new.tags) WHERE type = 'text' ON CONFLICT DO NOTHING;
END;

CREATE TRIGGER media_tags_update AFTER UPDATE OF tags, account_id ON media BEGIN
    DELETE FROM media_tags WHERE media_id = new.id;
    INSERT INTO media_tags SELECT new.id, new.account_id, value FROM json_each(new.tags) WHERE type = 'text' ON CONFLICT DO NOTHING;
END;

CREATE TRIGGER media_vectors_insert AFTER INSERT ON media_vectors BEGIN
    UPDATE media SET embedded = 1 WHERE id = new.media_id;
END;

CREATE TRIGGER media_vectors_delete AFTER DELETE ON media_vectors BEGIN
    UPDATE media SET embedded = 0 WHERE id = old.media_id;
END;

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

CREATE TRIGGER media_revision_update AFTER UPDATE OF account_id, created_at, deleted_at, duration, height, hidden, kind, model,
    origin, origin_ref, parent_id, set_id, tags, verdict, width ON media BEGIN
    INSERT INTO media_revisions VALUES (old.account_id, 1), (new.account_id, 1) ON CONFLICT DO UPDATE SET revision = revision + 1;
END;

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

INSERT INTO account_groups(id,name,all_models,features) VALUES ('user','User',1,'{"dream":true,"promptAssistant":true}');
INSERT INTO account_defaults VALUES (1,'user');
