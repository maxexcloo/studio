-- migration: 001_bookmarks.sql
CREATE TABLE reddit_bookmarks (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    list TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('post','subreddit','user')),
    id TEXT NOT NULL,
    saved_at INTEGER NOT NULL,
    PRIMARY KEY(account_id,list,kind,id)
);
CREATE INDEX reddit_bookmarks_list ON reddit_bookmarks(account_id,list,saved_at DESC);
-- migration: 002_feeds.sql
CREATE TABLE reddit_feeds (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    name TEXT NOT NULL,
    subreddits TEXT NOT NULL,
    user TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY(account_id,id)
);
-- migration: 003_saved_posts.sql
ALTER TABLE reddit_bookmarks ADD COLUMN post TEXT NOT NULL DEFAULT '';
ALTER TABLE reddit_feeds ADD COLUMN position INTEGER NOT NULL DEFAULT 0;
-- migration: 004_hides.sql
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
-- migration: 005_liked.sql
-- The default collection is named as the screens name it: Liked.
UPDATE OR IGNORE reddit_bookmarks SET list='Liked' WHERE list='Saved';
DELETE FROM reddit_bookmarks WHERE list='Saved';
