-- migration: 001_bookmarks.sql
CREATE TABLE civitai_bookmarks (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK(kind IN ('model','media')),
    id INTEGER NOT NULL CHECK(id>0),
    saved_at INTEGER NOT NULL,
    PRIMARY KEY(account_id,kind,id)
);
CREATE INDEX civitai_bookmarks_list ON civitai_bookmarks(account_id,saved_at DESC);

CREATE TABLE civitai_model_links (
    model_id INTEGER PRIMARY KEY CHECK(model_id>0),
    radiance_model TEXT NOT NULL
);
-- migration: 002_pages.sql
CREATE TABLE civitai_pages (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    name TEXT NOT NULL,
    path TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY(account_id,id)
);
-- migration: 003_drop_model_links.sql
DROP TABLE civitai_model_links;
-- migration: 004_lists.sql
ALTER TABLE civitai_bookmarks ADD COLUMN note TEXT NOT NULL DEFAULT '';

CREATE TABLE civitai_lists (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    name TEXT NOT NULL COLLATE NOCASE,
    UNIQUE(account_id,name)
);

CREATE TABLE civitai_list_items (
    list_id INTEGER NOT NULL REFERENCES civitai_lists(id) ON DELETE CASCADE,
    account_id INTEGER NOT NULL,
    kind TEXT NOT NULL,
    id INTEGER NOT NULL,
    PRIMARY KEY(list_id,kind,id),
    FOREIGN KEY(account_id,kind,id) REFERENCES civitai_bookmarks(account_id,kind,id) ON DELETE CASCADE
);
CREATE INDEX civitai_list_items_bookmark ON civitai_list_items(account_id,kind,id);
-- migration: 005_sync.sql
-- An account's own Civitai API key, sealed, and how its last sync went.
CREATE TABLE civitai_accounts (
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    sealed BLOB NOT NULL,
    username TEXT NOT NULL,
    synced_at INTEGER NOT NULL DEFAULT 0,
    failed TEXT NOT NULL DEFAULT ''
);

-- The Civitai collection each kind of a list syncs with, under the name Civitai last gave it. A
-- collection whose list was deleted in Studio keeps its row without one, so it isn't brought back.
CREATE TABLE civitai_collections (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    collection_id INTEGER NOT NULL,
    kind TEXT NOT NULL,
    list_id INTEGER REFERENCES civitai_lists(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    PRIMARY KEY(account_id,collection_id)
);
CREATE UNIQUE INDEX civitai_collections_list ON civitai_collections(list_id,kind) WHERE list_id IS NOT NULL;

-- What a list and its collection both held after the last sync, which tells an item removed on
-- one side from one added on the other. Refused marks an item Civitai wouldn't take.
CREATE TABLE civitai_synced_items (
    list_id INTEGER NOT NULL REFERENCES civitai_lists(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    id INTEGER NOT NULL,
    refused INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(list_id,kind,id)
) WITHOUT ROWID;
-- migration: 006_follows.sql
CREATE TABLE civitai_follows (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    username TEXT NOT NULL COLLATE NOCASE,
    followed_at INTEGER NOT NULL,
    PRIMARY KEY(account_id,username)
);
-- migration: 007_hides.sql
-- What an account hid from its listings: images and videos, models and creators.
CREATE TABLE civitai_hides (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK(kind IN ('media','model','creator')),
    key TEXT NOT NULL COLLATE NOCASE,
    name TEXT NOT NULL,
    thumbnail TEXT NOT NULL DEFAULT '',
    hidden_at INTEGER NOT NULL,
    PRIMARY KEY(account_id,kind,key)
);
