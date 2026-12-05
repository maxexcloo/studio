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
