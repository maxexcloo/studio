-- LibreChat conversations imported as chats, by LibreChat's conversation ID (the chat's ID), with
-- the hash of what was written. A row outlives its chat so a deleted import stays deleted until
-- LibreChat changes it.
CREATE TABLE chat_librechat (
    conversation_id TEXT PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    hash TEXT NOT NULL
);
