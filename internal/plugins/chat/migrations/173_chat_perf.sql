-- The files each message attaches, read from its value as it is saved, so finding whether a file is
-- still attached never reads every message.
CREATE TABLE chat_message_files (
    message_id INTEGER NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
    file_id INTEGER NOT NULL REFERENCES chat_files(id) ON DELETE CASCADE,
    PRIMARY KEY (message_id, file_id)
) WITHOUT ROWID;
CREATE INDEX chat_message_files_file ON chat_message_files(file_id);
INSERT OR IGNORE INTO chat_message_files(message_id, file_id)
SELECT m.id, c.id FROM chat_messages m, json_each(m.value, '$.files') f JOIN chat_files c ON c.id = f.value->>'id'
WHERE m.value LIKE '%"files"%';

CREATE TRIGGER chat_message_files_insert AFTER INSERT ON chat_messages WHEN new.value LIKE '%"files"%'
BEGIN
    INSERT OR IGNORE INTO chat_message_files(message_id, file_id)
    SELECT new.id, c.id FROM json_each(new.value, '$.files') f JOIN chat_files c ON c.id = f.value->>'id';
END;
CREATE TRIGGER chat_message_files_update AFTER UPDATE OF value ON chat_messages
WHEN old.value LIKE '%"files"%' OR new.value LIKE '%"files"%'
BEGIN
    DELETE FROM chat_message_files WHERE message_id = new.id;
    INSERT OR IGNORE INTO chat_message_files(message_id, file_id)
    SELECT new.id, c.id FROM json_each(new.value, '$.files') f JOIN chat_files c ON c.id = f.value->>'id';
END;

-- A file goes with the last message that attaches it. A queued message leaves the queue as a new row
-- when it is sent, so its files stay. This runs before the message's own rows above go with it.
DROP TRIGGER chat_files_unused;
CREATE TRIGGER chat_files_unused BEFORE DELETE ON chat_messages WHEN old.queue = ''
BEGIN
    DELETE FROM chat_files WHERE id IN (SELECT file_id FROM chat_message_files WHERE message_id = old.id)
        AND NOT EXISTS (SELECT 1 FROM chat_message_files o WHERE o.file_id = chat_files.id AND o.message_id <> old.id);
END;

-- A file's bytes are on disk, named by their SHA-256. One uploaded before has no hash and keeps its
-- bytes in data, so the copy made before this migration still opens in an older Studio.
ALTER TABLE chat_files ADD COLUMN hash TEXT NOT NULL DEFAULT '';
ALTER TABLE chat_files ADD COLUMN size INTEGER NOT NULL DEFAULT 0;
CREATE INDEX chat_files_hash ON chat_files(hash) WHERE hash <> '';

-- The list reads both its orders from this index, and each chat's newest text from its own row.
CREATE INDEX chat_conversations_list ON chat_conversations(account_id, pinned, updated_at DESC, id DESC);
ALTER TABLE chat_conversations ADD COLUMN preview TEXT NOT NULL DEFAULT '';
UPDATE chat_conversations SET preview = coalesce((SELECT substr(m.content, 1, 200) FROM chat_messages m
    WHERE m.conversation_id = chat_conversations.id AND m.id <= chat_conversations.head AND m.queue = ''
        AND m.role IN ('user', 'assistant') AND m.content <> '' ORDER BY m.id DESC LIMIT 1), '');
CREATE TRIGGER chat_preview_head AFTER UPDATE OF head ON chat_conversations
BEGIN
    UPDATE chat_conversations SET preview = coalesce((SELECT substr(m.content, 1, 200) FROM chat_messages m
        WHERE m.conversation_id = new.id AND m.id <= new.head AND m.queue = ''
            AND m.role IN ('user', 'assistant') AND m.content <> '' ORDER BY m.id DESC LIMIT 1), '')
    WHERE id = new.id;
END;
CREATE TRIGGER chat_preview_update AFTER UPDATE OF content ON chat_messages
WHEN new.queue = '' AND new.role IN ('user', 'assistant') AND old.content <> new.content
BEGIN
    UPDATE chat_conversations SET preview = coalesce((SELECT substr(m.content, 1, 200) FROM chat_messages m
        WHERE m.conversation_id = chat_conversations.id AND m.id <= chat_conversations.head AND m.queue = ''
            AND m.role IN ('user', 'assistant') AND m.content <> '' ORDER BY m.id DESC LIMIT 1), '')
    WHERE id = new.conversation_id;
END;
CREATE TRIGGER chat_preview_delete AFTER DELETE ON chat_messages
WHEN old.queue = '' AND old.role IN ('user', 'assistant')
BEGIN
    UPDATE chat_conversations SET preview = coalesce((SELECT substr(m.content, 1, 200) FROM chat_messages m
        WHERE m.conversation_id = chat_conversations.id AND m.id <= chat_conversations.head AND m.queue = ''
            AND m.role IN ('user', 'assistant') AND m.content <> '' ORDER BY m.id DESC LIMIT 1), '')
    WHERE id = old.conversation_id;
END;

-- What people and their models say, for search. Trigrams find any part of a word, as LIKE did. Only
-- which messages hold each is kept, as where in them makes the index several times slower to write.
CREATE VIRTUAL TABLE chat_search USING fts5(content, content='chat_messages', content_rowid='id', tokenize='trigram', detail=none, columnsize=0);
INSERT INTO chat_search(rowid, content)
SELECT id, content FROM chat_messages WHERE role IN ('user', 'assistant') AND content <> '';
CREATE TRIGGER chat_search_insert AFTER INSERT ON chat_messages WHEN new.role IN ('user', 'assistant') AND new.content <> ''
BEGIN
    INSERT INTO chat_search(rowid, content) VALUES (new.id, new.content);
END;
CREATE TRIGGER chat_search_delete AFTER DELETE ON chat_messages WHEN old.role IN ('user', 'assistant') AND old.content <> ''
BEGIN
    INSERT INTO chat_search(chat_search, rowid, content) VALUES ('delete', old.id, old.content);
END;
CREATE TRIGGER chat_search_update AFTER UPDATE OF content, role ON chat_messages
WHEN old.content <> new.content OR old.role <> new.role
BEGIN
    INSERT INTO chat_search(chat_search, rowid, content)
    SELECT 'delete', old.id, old.content WHERE old.role IN ('user', 'assistant') AND old.content <> '';
    INSERT INTO chat_search(rowid, content)
    SELECT new.id, new.content WHERE new.role IN ('user', 'assistant') AND new.content <> '';
END;
