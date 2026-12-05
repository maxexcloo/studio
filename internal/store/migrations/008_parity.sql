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
