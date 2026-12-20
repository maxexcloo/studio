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
