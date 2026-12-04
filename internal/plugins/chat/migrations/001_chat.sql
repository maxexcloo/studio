CREATE TABLE chat_conversations (
    id TEXT PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    model TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('idle','running','failed')),
    error TEXT NOT NULL,
    turn TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX chat_account ON chat_conversations(account_id,updated_at DESC,id);
CREATE TABLE chat_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id TEXT NOT NULL REFERENCES chat_conversations(id) ON DELETE CASCADE,
    turn TEXT NOT NULL,
    role TEXT NOT NULL,
    value TEXT NOT NULL CHECK(json_valid(value))
);
CREATE INDEX chat_message_order ON chat_messages(conversation_id,id);
CREATE INDEX chat_user_turns ON chat_messages(conversation_id,id) WHERE role='user';
