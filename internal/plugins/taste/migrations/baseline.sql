CREATE TABLE taste_resets (
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    verdict_cursor INTEGER NOT NULL,
    reset_at INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE taste_ratings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL
);
CREATE INDEX taste_ratings_account ON taste_ratings(account_id, created_at DESC);

CREATE TABLE taste_choices (
    rating_id INTEGER NOT NULL REFERENCES taste_ratings(id) ON DELETE CASCADE,
    media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    weight REAL NOT NULL,
    PRIMARY KEY (rating_id, media_id)
);
CREATE INDEX taste_choices_media ON taste_choices(media_id);

CREATE TABLE taste_work (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    text TEXT NOT NULL,
    due INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (account_id, key)
);
CREATE INDEX taste_work_due ON taste_work(due, account_id);

CREATE TABLE taste_profiles (
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    value TEXT NOT NULL CHECK (json_valid(value) AND json_type(value)='object')
);

CREATE TABLE taste_dirty (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    PRIMARY KEY (account_id, media_id)
);
CREATE INDEX taste_dirty_media ON taste_dirty(media_id);

CREATE TABLE taste_vectors (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    value BLOB NOT NULL,
    PRIMARY KEY (account_id, key)
);

CREATE TABLE taste_notes (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    text TEXT NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE INDEX taste_notes_account ON taste_notes(account_id, id);

CREATE TABLE taste_asks (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('want', 'avoid')),
    key TEXT NOT NULL,
    phrase TEXT NOT NULL,
    source TEXT NOT NULL,
    weight REAL NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE (account_id, kind, key, source)
);
CREATE INDEX taste_asks_source ON taste_asks(account_id, source);

CREATE TABLE taste_dismissed (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    key TEXT NOT NULL,
    PRIMARY KEY (account_id, kind, key)
) WITHOUT ROWID;

CREATE TABLE taste_jobs_read (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    job_id INTEGER NOT NULL
);

CREATE TABLE taste_discards (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    prompt TEXT NOT NULL,
    title TEXT NOT NULL,
    model TEXT NOT NULL,
    kind TEXT NOT NULL,
    width INTEGER NOT NULL,
    height INTEGER NOT NULL,
    loras TEXT NOT NULL,
    caption TEXT NOT NULL,
    tags TEXT NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE INDEX taste_discards_account ON taste_discards(account_id, id);

CREATE TABLE taste_suggestions (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('always', 'never', 'loosen', 'generalise', 'remove')),
    key TEXT NOT NULL,
    title TEXT NOT NULL,
    why TEXT NOT NULL,
    change TEXT NOT NULL CHECK (json_valid(change)),
    evidence INTEGER NOT NULL,
    preview INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'refused')),
    created_at INTEGER NOT NULL,
    decided_at INTEGER
);
CREATE INDEX taste_suggestions_account ON taste_suggestions(account_id, status);

CREATE TABLE taste_tidy_runs (
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    ran_at INTEGER NOT NULL
);

CREATE TABLE taste_seen (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    seen_at INTEGER NOT NULL,
    PRIMARY KEY (account_id, key)
) WITHOUT ROWID;

CREATE TABLE taste_ask_aliases (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    key TEXT NOT NULL,
    into_key TEXT NOT NULL,
    PRIMARY KEY (account_id, kind, key)
) WITHOUT ROWID;

CREATE TRIGGER taste_dirty_media_insert AFTER INSERT ON media BEGIN
    INSERT INTO taste_dirty VALUES (new.account_id, new.id) ON CONFLICT DO NOTHING;
END;

CREATE TRIGGER taste_dirty_rating_insert AFTER INSERT ON taste_choices BEGIN
    INSERT INTO taste_dirty SELECT account_id,new.media_id FROM taste_ratings WHERE id=new.rating_id ON CONFLICT DO NOTHING;
END;

CREATE TRIGGER taste_dirty_media_update AFTER UPDATE OF prompt,title,path,verdict,deleted_at,caption,tags ON media
WHEN new.deleted_at IS NULL BEGIN
    INSERT OR IGNORE INTO taste_dirty VALUES (new.account_id, new.id);
END;

CREATE TRIGGER taste_discard BEFORE DELETE ON media
WHEN old.origin IN ('composer', 'chat') AND old.action IN ('', 'edit', 'recreate', 'animate', 'extend') AND old.kind <> 'audio'
    AND old.prompt <> '' AND old.hidden = 0 AND old.verdict <> 'star' AND old.deleted_at IS NULL
    AND old.created_at > (unixepoch() - 86400) * 1000 AND EXISTS (SELECT 1 FROM accounts WHERE id = old.account_id)
BEGIN
    INSERT INTO taste_discards(account_id, prompt, title, model, kind, width, height, loras, caption, tags, created_at)
    VALUES (old.account_id, old.prompt, old.title, old.model, old.kind, old.width, old.height,
        (SELECT json_group_array(name) FROM media_loras WHERE media_id = old.id), old.caption, old.tags, unixepoch() * 1000);
    DELETE FROM taste_discards WHERE account_id = old.account_id AND id NOT IN
        (SELECT id FROM taste_discards WHERE account_id = old.account_id ORDER BY id DESC LIMIT 40);
END;

-- Taste turned on in a Studio with items already learns from them.
INSERT INTO taste_dirty SELECT account_id, id FROM media WHERE deleted_at IS NULL;
INSERT INTO taste_jobs_read VALUES (1, coalesce((SELECT max(id) FROM jobs WHERE created_at < (unixepoch() - 90 * 86400) * 1000), 0));

-- Library's LoRA stars become Taste likes and its hides dislikes; the table is made where Library never ran.
CREATE TABLE IF NOT EXISTS library_lora_ratings (account_id INTEGER, name TEXT, rating TEXT, updated_at INTEGER);
INSERT INTO taste_profiles
SELECT DISTINCT account_id, '{"likes":{"text":"","refs":[]},"dislikes":{"text":"","refs":[]},"areas":["dream","suggestions"]}'
FROM library_lora_ratings WHERE true
ON CONFLICT(account_id) DO NOTHING;
UPDATE taste_profiles SET value=json_set(value,
    '$.likes.refs', (SELECT json_group_array(json(v)) FROM (
        SELECT value AS v FROM json_each(taste_profiles.value, '$.likes.refs')
        UNION ALL SELECT json_object('kind', 'loras', 'id', r.name) FROM library_lora_ratings r
        WHERE r.account_id=taste_profiles.account_id AND r.rating='star'
        AND NOT EXISTS (SELECT 1 FROM json_each(taste_profiles.value, '$.likes.refs') e WHERE e.value->>'kind'='loras' AND e.value->>'id'=r.name))),
    '$.dislikes.refs', (SELECT json_group_array(json(v)) FROM (
        SELECT value AS v FROM json_each(taste_profiles.value, '$.dislikes.refs')
        UNION ALL SELECT json_object('kind', 'loras', 'id', r.name) FROM library_lora_ratings r
        WHERE r.account_id=taste_profiles.account_id AND r.rating='hide'
        AND NOT EXISTS (SELECT 1 FROM json_each(taste_profiles.value, '$.dislikes.refs') e WHERE e.value->>'kind'='loras' AND e.value->>'id'=r.name))))
WHERE account_id IN (SELECT account_id FROM library_lora_ratings);
DROP TABLE library_lora_ratings;
