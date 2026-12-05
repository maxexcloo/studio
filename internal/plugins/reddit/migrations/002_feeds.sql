CREATE TABLE reddit_feeds (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    name TEXT NOT NULL,
    subreddits TEXT NOT NULL,
    user TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY(account_id,id)
);
