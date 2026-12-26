CREATE TABLE shares_runs (
    token_hash TEXT PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    group_id INTEGER NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE INDEX shares_runs_created ON shares_runs(created_at);

CREATE TABLE shares_chats (
    chat_id TEXT PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    salt TEXT NOT NULL,
    title TEXT NOT NULL,
    messages TEXT NOT NULL CHECK(json_valid(messages)),
    created_at INTEGER NOT NULL
);
CREATE INDEX shares_chats_account ON shares_chats(account_id, created_at DESC);
