-- An account's own version of a list Dream draws new ideas from, kept only where it differs from
-- the shipped one.
CREATE TABLE dream_idea_lists (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    list TEXT NOT NULL,
    entries TEXT NOT NULL CHECK(json_valid(entries)),
    PRIMARY KEY(account_id, list)
);
