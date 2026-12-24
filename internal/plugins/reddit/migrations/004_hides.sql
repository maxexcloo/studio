-- What an account hid from its listings: posts, the people who post them and subreddits.
CREATE TABLE reddit_hides (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK(kind IN ('post','user','subreddit')),
    key TEXT NOT NULL COLLATE NOCASE,
    name TEXT NOT NULL,
    thumbnail TEXT NOT NULL DEFAULT '',
    hidden_at INTEGER NOT NULL,
    PRIMARY KEY(account_id,kind,key)
);
