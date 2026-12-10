-- A message's role is one a chat knows, and an item keeps a recreation for each model it was written for.
CREATE TABLE chat_messages_new (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id TEXT NOT NULL REFERENCES chat_conversations(id) ON DELETE CASCADE,
    turn TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('system', 'user', 'assistant', 'tool')),
    value TEXT NOT NULL CHECK(json_valid(value))
);
INSERT INTO chat_messages_new
SELECT id, conversation_id, turn, iif(role IN ('system', 'user', 'assistant', 'tool'), role, 'assistant'), value FROM chat_messages;
DELETE FROM sqlite_sequence WHERE name = 'chat_messages_new';
INSERT INTO sqlite_sequence SELECT 'chat_messages_new', seq FROM sqlite_sequence WHERE name = 'chat_messages';
DROP TABLE chat_messages;
ALTER TABLE chat_messages_new RENAME TO chat_messages;
CREATE INDEX chat_message_order ON chat_messages(conversation_id,id);
CREATE INDEX chat_user_turns ON chat_messages(conversation_id,id) WHERE role='user';

CREATE TABLE chat_recreations_new (
    media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    model TEXT NOT NULL,
    description TEXT NOT NULL,
    recreation TEXT NOT NULL CHECK(json_valid(recreation)),
    PRIMARY KEY (media_id, model)
);
INSERT INTO chat_recreations_new SELECT media_id, coalesce(recreation->>'$.model', ''), description, recreation FROM chat_recreations;
DROP TABLE chat_recreations;
ALTER TABLE chat_recreations_new RENAME TO chat_recreations;
