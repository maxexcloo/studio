CREATE TABLE chat_conversations (
    id TEXT PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    model TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('idle','running','failed')),
    error TEXT NOT NULL,
    turn TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    title_auto INTEGER NOT NULL DEFAULT 0,
    context_from INTEGER NOT NULL DEFAULT 0,
    head INTEGER NOT NULL DEFAULT 0,
    draft TEXT NOT NULL DEFAULT '',
    instructions TEXT NOT NULL DEFAULT '',
    thinking TEXT NOT NULL DEFAULT '',
    pinned INTEGER NOT NULL DEFAULT 0,
    summary TEXT NOT NULL DEFAULT '',
    summary_to INTEGER NOT NULL DEFAULT 0,
    variety TEXT NOT NULL DEFAULT '',
    servers TEXT NOT NULL DEFAULT '[]',
    next TEXT NOT NULL DEFAULT '[]',
    allowed TEXT NOT NULL DEFAULT ''
);
CREATE INDEX chat_account ON chat_conversations(account_id,updated_at DESC,id);

CREATE TABLE chat_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id TEXT NOT NULL REFERENCES chat_conversations(id) ON DELETE CASCADE,
    turn TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('system', 'user', 'assistant', 'tool')),
    value TEXT NOT NULL CHECK(json_valid(value)),
    content TEXT NOT NULL DEFAULT '',
    queue TEXT NOT NULL DEFAULT '' CHECK(queue IN ('','next','steer')),
    parent INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX chat_message_order ON chat_messages(conversation_id,id);
CREATE INDEX chat_user_turns ON chat_messages(conversation_id,id) WHERE role='user';
CREATE INDEX chat_message_children ON chat_messages(conversation_id, parent) WHERE queue = '';

CREATE TABLE chat_recreations (
    media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    model TEXT NOT NULL,
    description TEXT NOT NULL,
    recreation TEXT NOT NULL CHECK(json_valid(recreation)),
    PRIMARY KEY (media_id, model)
);

CREATE TABLE chat_files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    mime TEXT NOT NULL,
    data BLOB NOT NULL,
    created_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX chat_files_account ON chat_files(account_id);
CREATE INDEX chat_files_created ON chat_files(created_at);

CREATE TRIGGER chat_files_unused AFTER DELETE ON chat_messages WHEN old.queue='' AND old.value LIKE '%"files"%'
BEGIN
    DELETE FROM chat_files WHERE id IN (SELECT f.value->>'id' FROM json_each(old.value,'$.files') f)
        AND NOT EXISTS (SELECT 1 FROM chat_messages m, json_each(m.value,'$.files') f
            WHERE m.value LIKE '%"files"%' AND f.value->>'id'=chat_files.id);
END;
