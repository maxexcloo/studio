CREATE TABLE reddit_bookmarks (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    list TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('post','subreddit','user')),
    id TEXT NOT NULL,
    saved_at INTEGER NOT NULL,
    PRIMARY KEY(account_id,list,kind,id)
);
CREATE INDEX reddit_bookmarks_list ON reddit_bookmarks(account_id,list,saved_at DESC);
