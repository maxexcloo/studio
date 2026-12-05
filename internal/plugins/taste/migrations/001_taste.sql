CREATE TABLE taste_resets (
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    verdict_cursor INTEGER NOT NULL
);
CREATE TABLE taste_ratings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL
);
CREATE INDEX taste_ratings_account ON taste_ratings(account_id, created_at DESC);
CREATE TABLE taste_choices (
    rating_id INTEGER NOT NULL REFERENCES taste_ratings(id) ON DELETE CASCADE,
    media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    weight REAL NOT NULL,
    PRIMARY KEY (rating_id, media_id)
);
CREATE TABLE taste_vectors (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    PRIMARY KEY (account_id, key)
);
