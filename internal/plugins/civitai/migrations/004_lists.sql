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
