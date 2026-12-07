CREATE TABLE civitai_pages (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    name TEXT NOT NULL,
    path TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY(account_id,id)
);
