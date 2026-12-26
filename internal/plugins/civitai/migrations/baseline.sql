CREATE TABLE civitai_bookmarks (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK(kind IN ('model','media')),
    id INTEGER NOT NULL CHECK(id>0),
    saved_at INTEGER NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    PRIMARY KEY(account_id,kind,id)
);
CREATE INDEX civitai_bookmarks_list ON civitai_bookmarks(account_id,saved_at DESC);

CREATE TABLE civitai_pages (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    name TEXT NOT NULL,
    path TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY(account_id,id)
);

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

CREATE TABLE civitai_accounts (
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    sealed BLOB NOT NULL,
    username TEXT NOT NULL,
    synced_at INTEGER NOT NULL DEFAULT 0,
    failed TEXT NOT NULL DEFAULT ''
);

CREATE TABLE civitai_collections (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    collection_id INTEGER NOT NULL,
    kind TEXT NOT NULL,
    list_id INTEGER REFERENCES civitai_lists(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    PRIMARY KEY(account_id,collection_id)
);
CREATE UNIQUE INDEX civitai_collections_list ON civitai_collections(list_id,kind) WHERE list_id IS NOT NULL;

CREATE TABLE civitai_synced_items (
    list_id INTEGER NOT NULL REFERENCES civitai_lists(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    id INTEGER NOT NULL,
    refused INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(list_id,kind,id)
) WITHOUT ROWID;

CREATE TABLE civitai_follows (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    username TEXT NOT NULL COLLATE NOCASE,
    followed_at INTEGER NOT NULL,
    PRIMARY KEY(account_id,username)
);

CREATE TABLE civitai_hides (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK(kind IN ('media','model','creator')),
    key TEXT NOT NULL COLLATE NOCASE,
    name TEXT NOT NULL,
    thumbnail TEXT NOT NULL DEFAULT '',
    hidden_at INTEGER NOT NULL,
    PRIMARY KEY(account_id,kind,key)
);
