-- A chat's one public link: the title, and the messages with their items, it had when shared or
-- last updated.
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
