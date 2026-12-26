CREATE TABLE reddit_bookmarks (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    list TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('post','subreddit','user')),
    id TEXT NOT NULL,
    saved_at INTEGER NOT NULL,
    post TEXT NOT NULL DEFAULT '',
    PRIMARY KEY(account_id,list,kind,id)
);
CREATE INDEX reddit_bookmarks_list ON reddit_bookmarks(account_id,list,saved_at DESC);

CREATE TABLE reddit_feeds (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    name TEXT NOT NULL,
    subreddits TEXT NOT NULL,
    user TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    position INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(account_id,id)
);

CREATE TABLE reddit_hides (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK(kind IN ('post','user','subreddit')),
    key TEXT NOT NULL COLLATE NOCASE,
    name TEXT NOT NULL,
    thumbnail TEXT NOT NULL DEFAULT '',
    hidden_at INTEGER NOT NULL,
    PRIMARY KEY(account_id,kind,key)
);
