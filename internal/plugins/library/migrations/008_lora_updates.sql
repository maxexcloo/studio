CREATE TABLE library_lora_updates (
    id TEXT PRIMARY KEY,
    version_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    checked_at INTEGER NOT NULL
) WITHOUT ROWID;
