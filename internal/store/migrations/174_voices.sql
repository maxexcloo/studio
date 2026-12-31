-- The voices an account keeps to clone again: a clip of its gallery, and what it says. A voice goes with its clip.
CREATE TABLE voices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    name TEXT NOT NULL COLLATE NOCASE,
    media INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    transcript TEXT NOT NULL,
    UNIQUE(account_id, name)
);
CREATE INDEX voices_media ON voices(media);
