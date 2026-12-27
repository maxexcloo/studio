-- The saved characters a chat keeps in what it makes, in the order they were picked.
CREATE TABLE chat_characters (
    id INTEGER PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES chat_conversations(id) ON DELETE CASCADE,
    character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    UNIQUE (conversation_id, character_id)
);
CREATE INDEX chat_characters_character ON chat_characters(character_id);
