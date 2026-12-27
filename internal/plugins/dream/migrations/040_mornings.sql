-- An account's latest Morning Picks, kept as built so judging one doesn't change the rest.
CREATE TABLE dream_mornings (
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    built_at INTEGER NOT NULL,
    summary TEXT NOT NULL CHECK(json_valid(summary))
);
