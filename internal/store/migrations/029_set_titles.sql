CREATE TABLE set_titles (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    set_id TEXT NOT NULL,
    title TEXT NOT NULL,
    PRIMARY KEY (account_id, set_id)
) WITHOUT ROWID;
