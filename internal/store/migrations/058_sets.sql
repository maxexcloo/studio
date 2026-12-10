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
