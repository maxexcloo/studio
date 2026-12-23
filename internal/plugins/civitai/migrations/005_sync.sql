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
