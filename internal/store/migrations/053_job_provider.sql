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
