CREATE TABLE civitai_follows (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    username TEXT NOT NULL COLLATE NOCASE,
    followed_at INTEGER NOT NULL,
    PRIMARY KEY(account_id,username)
);
