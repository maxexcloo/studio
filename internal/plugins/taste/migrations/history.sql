-- migration: 001_taste.sql
CREATE TABLE taste_resets (
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    verdict_cursor INTEGER NOT NULL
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
CREATE TABLE taste_vectors (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    PRIMARY KEY (account_id, key)
);
-- migration: 002_work.sql
CREATE TABLE taste_dirty (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    media_id INTEGER NOT NULL,
    PRIMARY KEY (account_id, media_id)
);
CREATE TABLE taste_work (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    text TEXT NOT NULL,
    path TEXT NOT NULL,
    due INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (account_id, key)
);
CREATE INDEX taste_work_due ON taste_work(due, account_id);

CREATE TRIGGER taste_dirty_media_insert AFTER INSERT ON media BEGIN
    INSERT OR IGNORE INTO taste_dirty VALUES (new.account_id, new.id);
END;
CREATE TRIGGER taste_dirty_media_update AFTER UPDATE OF prompt,title,path,verdict,deleted_at ON media
WHEN new.deleted_at IS NULL BEGIN
    INSERT OR IGNORE INTO taste_dirty VALUES (new.account_id, new.id);
END;

INSERT INTO taste_dirty SELECT account_id,id FROM media WHERE deleted_at IS NULL;

CREATE TRIGGER taste_dirty_rating_insert AFTER INSERT ON taste_choices BEGIN
    INSERT OR IGNORE INTO taste_dirty SELECT account_id,new.media_id FROM taste_ratings WHERE id=new.rating_id;
END;
-- migration: 003_profiles.sql
CREATE TABLE taste_profiles (
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    value TEXT NOT NULL CHECK (json_valid(value) AND json_type(value)='object')
);
-- migration: 004_captions.sql
-- The gallery describer's captions and tags feed Taste's embeddings, so a new one refreshes them.
DROP TRIGGER taste_dirty_media_update;
CREATE TRIGGER taste_dirty_media_update AFTER UPDATE OF prompt,title,path,verdict,deleted_at,caption,tags ON media
WHEN new.deleted_at IS NULL BEGIN
    INSERT OR IGNORE INTO taste_dirty VALUES (new.account_id, new.id);
END;
-- Captions now come from media, so Taste's own caption vectors are stale.
DELETE FROM taste_work;
DELETE FROM taste_vectors;
INSERT OR IGNORE INTO taste_dirty SELECT account_id,id FROM media WHERE deleted_at IS NULL;
-- migration: 005_trigger_conflicts.sql
-- An UPSERT's conflict policy overrides OR IGNORE inside the triggers it fires, such as the legacy
-- sync's media upsert, so marking work uses ON CONFLICT DO NOTHING.
DROP TRIGGER taste_dirty_media_insert;
CREATE TRIGGER taste_dirty_media_insert AFTER INSERT ON media BEGIN
    INSERT INTO taste_dirty VALUES (new.account_id, new.id) ON CONFLICT DO NOTHING;
END;
DROP TRIGGER taste_dirty_media_update;
CREATE TRIGGER taste_dirty_media_update AFTER UPDATE OF prompt,title,path,verdict,deleted_at,caption,tags ON media
WHEN new.deleted_at IS NULL BEGIN
    INSERT INTO taste_dirty VALUES (new.account_id, new.id) ON CONFLICT DO NOTHING;
END;
DROP TRIGGER taste_dirty_rating_insert;
CREATE TRIGGER taste_dirty_rating_insert AFTER INSERT ON taste_choices BEGIN
    INSERT INTO taste_dirty SELECT account_id,new.media_id FROM taste_ratings WHERE id=new.rating_id ON CONFLICT DO NOTHING;
END;
-- migration: 006_choice_media.sql
-- Deleting an item looks up the ratings that chose it.
CREATE INDEX taste_choices_media ON taste_choices(media_id);
-- migration: 007_likes_dislikes.sql
-- Taste Notes and each area's guidance, labelled, become Likes text; Favourites and Prefer Less
-- become Likes' and Dislikes' picks, each Exclusion a Dislikes word marked never, and each area's
-- switch an entry in areas.
WITH areas(name, label, on_by_default) AS (VALUES
    ('chats', 'Chats', 0), ('dream', 'Dream', 1), ('suggestions', 'Suggestions', 1), ('writing', 'Prompt writing', 0))
UPDATE taste_profiles AS p SET value = json_object(
    'likes', json_object(
        'text', coalesce((SELECT group_concat(part, char(10) || char(10)) FROM (
            SELECT 0 n, p.value ->> '$.notes' part
            UNION ALL SELECT row_number() OVER (ORDER BY label), label || ' guidance: ' || nullif(p.value ->> ('$.areas.' || name || '.guidance'), '')
            FROM areas ORDER BY n) WHERE part != ''), ''),
        'refs', json((SELECT json_group_array(json_object('kind', k.key, 'id', v.value))
            FROM json_each(p.value, '$.favourites') k, json_each(k.value) v WHERE json_type(k.value) = 'array'))),
    'dislikes', json_object('text', '',
        'refs', json((SELECT json_group_array(json(ref)) FROM (
            SELECT json_object('kind', k.key, 'id', v.value) ref
            FROM json_each(p.value, '$.less') k, json_each(k.value) v WHERE json_type(k.value) = 'array'
            UNION ALL SELECT json_object('kind', 'words', 'id', e.value, 'never', json('true'))
            FROM json_each(p.value, '$.exclusions') e WHERE json_type(p.value, '$.exclusions') = 'array')))),
    'areas', json((SELECT json_group_array(name) FROM areas
        WHERE coalesce(p.value ->> ('$.areas.' || name || '.taste'), on_by_default)))
);
-- migration: 008_drop_legacy.sql
-- Taste no longer learns from the previous app's imported history.
DELETE FROM taste_dirty WHERE media_id = 0;
-- migration: 009_dirty_media.sql
-- Deleting an item removes its pending Taste work, found by index.
DROP TRIGGER taste_dirty_media_insert;
DROP TRIGGER taste_dirty_media_update;
DROP TRIGGER taste_dirty_rating_insert;
CREATE TABLE taste_dirty_new (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    PRIMARY KEY (account_id, media_id)
);
INSERT INTO taste_dirty_new SELECT account_id, media_id FROM taste_dirty WHERE media_id IN (SELECT id FROM media);
DROP TABLE taste_dirty;
ALTER TABLE taste_dirty_new RENAME TO taste_dirty;
CREATE INDEX taste_dirty_media ON taste_dirty(media_id);
CREATE TRIGGER taste_dirty_media_insert AFTER INSERT ON media BEGIN
    INSERT INTO taste_dirty VALUES (new.account_id, new.id) ON CONFLICT DO NOTHING;
END;
CREATE TRIGGER taste_dirty_media_update AFTER UPDATE OF prompt,title,path,verdict,deleted_at,caption,tags ON media
WHEN new.deleted_at IS NULL BEGIN
    INSERT INTO taste_dirty VALUES (new.account_id, new.id) ON CONFLICT DO NOTHING;
END;
CREATE TRIGGER taste_dirty_rating_insert AFTER INSERT ON taste_choices BEGIN
    INSERT INTO taste_dirty SELECT account_id,new.media_id FROM taste_ratings WHERE id=new.rating_id ON CONFLICT DO NOTHING;
END;
-- migration: 010_drop_work_path.sql
ALTER TABLE taste_work DROP COLUMN path;
-- migration: 011_vector_blobs.sql
-- Vectors are stored as media_vectors stores them, in little-endian float32s. The cached JSON
-- vectors are dropped and refilled as Taste reads them.
DROP TABLE taste_vectors;
CREATE TABLE taste_vectors (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    value BLOB NOT NULL,
    PRIMARY KEY (account_id, key)
);
-- migration: 012_star_hide_trigger.sql
-- The store's Star and Hide migration dropped this trigger to replace media.verdict.
DROP TRIGGER IF EXISTS taste_dirty_media_update;
CREATE TRIGGER taste_dirty_media_update AFTER UPDATE OF prompt,title,path,verdict,deleted_at,caption,tags ON media
WHEN new.deleted_at IS NULL BEGIN
    INSERT OR IGNORE INTO taste_dirty VALUES (new.account_id, new.id);
END;
INSERT OR IGNORE INTO taste_dirty SELECT account_id, id FROM media WHERE verdict <> 'neutral' AND deleted_at IS NULL;
-- migration: 013_notes.sql
CREATE TABLE taste_notes (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    text TEXT NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE INDEX taste_notes_account ON taste_notes(account_id, id);
-- migration: 014_lora_ratings.sql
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
-- migration: 015_learnt_requests.sql
-- Taste learns from what people ask for and make, beside their ratings. Each request naming
-- something to make or leave out is a row; what enough requests name is learnt, unless dismissed.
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

-- The last job Taste read requests from, starting 90 days back.
CREATE TABLE taste_jobs_read (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    job_id INTEGER NOT NULL
);
INSERT INTO taste_jobs_read VALUES (1, coalesce((SELECT max(id) FROM jobs WHERE created_at < (unixepoch() - 90 * 86400) * 1000), 0));

-- A reset also forgets what was made before it.
ALTER TABLE taste_resets ADD COLUMN reset_at INTEGER NOT NULL DEFAULT 0;
UPDATE taste_resets SET reset_at = unixepoch() * 1000;

-- A person's own result deleted within a day of making it counts a little against what it shows.
-- An account's deletion takes its media after the account's row, so it records nothing.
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
-- migration: 016_shape_orientations.sql
-- Shapes become orientations: a width-over-height ratio within 0.9–1.1 is square, a wider one
-- landscape and a taller one portrait. Shapes meeting in one orientation merge, never if any was,
-- and one both liked and disliked stays liked.
CREATE TEMP TABLE shape_refs AS
SELECT p.account_id, side.key AS side, r.key AS n, r.value ->> 'kind' AS kind,
    CASE WHEN r.value ->> 'kind' != 'shapes' THEN r.value ->> 'id'
        WHEN CAST(r.value ->> 'id' AS REAL) > 1.1 THEN 'landscape'
        WHEN CAST(r.value ->> 'id' AS REAL) < 0.9 THEN 'portrait'
        ELSE 'square' END AS id,
    coalesce(r.value ->> 'never', 0) AS never
FROM taste_profiles p, json_each(p.value) side, json_each(side.value, '$.refs') r
WHERE side.key IN ('likes', 'dislikes');

DELETE FROM shape_refs AS d WHERE d.side = 'dislikes' AND d.kind = 'shapes'
    AND EXISTS (SELECT 1 FROM shape_refs l WHERE l.account_id = d.account_id AND l.side = 'likes' AND l.kind = 'shapes' AND l.id = d.id);

UPDATE taste_profiles AS p SET value = json_set(p.value,
    '$.likes.refs', json((SELECT json_group_array(json(ref)) FROM (
        SELECT CASE WHEN max(never) THEN json_object('kind', kind, 'id', id, 'never', json('true'))
            ELSE json_object('kind', kind, 'id', id) END ref
        FROM shape_refs WHERE account_id = p.account_id AND side = 'likes' GROUP BY kind, id ORDER BY min(n)))),
    '$.dislikes.refs', json((SELECT json_group_array(json(ref)) FROM (
        SELECT CASE WHEN max(never) THEN json_object('kind', kind, 'id', id, 'never', json('true'))
            ELSE json_object('kind', kind, 'id', id) END ref
        FROM shape_refs WHERE account_id = p.account_id AND side = 'dislikes' GROUP BY kind, id ORDER BY min(n)))))
WHERE EXISTS (SELECT 1 FROM shape_refs WHERE account_id = p.account_id AND kind = 'shapes');

DROP TABLE shape_refs;
-- migration: 017_resolution_bands.sql
-- Resolutions become the gallery's Size bands, each old tier the band that holds its long edge.
-- Tiers meeting in one band merge, never if any was, and one both liked and disliked stays liked.
CREATE TEMP TABLE resolution_refs AS
SELECT p.account_id, side.key AS side, r.key AS n, r.value ->> 'kind' AS kind,
    CASE WHEN r.value ->> 'kind' != 'resolutions' THEN r.value ->> 'id'
        WHEN r.value ->> 'id' IN ('0.5k', '1k', '480p') THEN 'up-to-1k'
        WHEN r.value ->> 'id' IN ('1.5k', '720p') THEN '1k-1.5k'
        ELSE '1.5k-2k' END AS id,
    coalesce(r.value ->> 'never', 0) AS never
FROM taste_profiles p, json_each(p.value) side, json_each(side.value, '$.refs') r
WHERE side.key IN ('likes', 'dislikes');

DELETE FROM resolution_refs AS d WHERE d.side = 'dislikes' AND d.kind = 'resolutions'
    AND EXISTS (SELECT 1 FROM resolution_refs l WHERE l.account_id = d.account_id AND l.side = 'likes' AND l.kind = 'resolutions' AND l.id = d.id);

UPDATE taste_profiles AS p SET value = json_set(p.value,
    '$.likes.refs', json((SELECT json_group_array(json(ref)) FROM (
        SELECT CASE WHEN max(never) THEN json_object('kind', kind, 'id', id, 'never', json('true'))
            ELSE json_object('kind', kind, 'id', id) END ref
        FROM resolution_refs WHERE account_id = p.account_id AND side = 'likes' GROUP BY kind, id ORDER BY min(n)))),
    '$.dislikes.refs', json((SELECT json_group_array(json(ref)) FROM (
        SELECT CASE WHEN max(never) THEN json_object('kind', kind, 'id', id, 'never', json('true'))
            ELSE json_object('kind', kind, 'id', id) END ref
        FROM resolution_refs WHERE account_id = p.account_id AND side = 'dislikes' GROUP BY kind, id ORDER BY min(n)))))
WHERE EXISTS (SELECT 1 FROM resolution_refs WHERE account_id = p.account_id AND kind = 'resolutions');

DROP TABLE resolution_refs;
-- migration: 018_tidy_ups.sql
-- Taste suggests tidy-ups of its own lists. Each waits for a press; a refused one comes back only
-- once its evidence doubles, so refused ones are kept.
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

-- When Taste last looked for tidy-ups, and when it first saw each entry, so one just added is never
-- called unmatched.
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

-- A requested phrase that means the same as one already learnt, or as one of the person's own
-- entries, counts towards that one instead of being learnt beside it.
CREATE TABLE taste_ask_aliases (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    key TEXT NOT NULL,
    into_key TEXT NOT NULL,
    PRIMARY KEY (account_id, kind, key)
) WITHOUT ROWID;
