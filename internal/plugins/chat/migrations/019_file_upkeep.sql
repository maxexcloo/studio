-- When files were uploaded, so ones never attached can be cleared after a day.
ALTER TABLE chat_files ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0;
-- A file goes with the last message that attaches it, whether the message or its chat is deleted.
CREATE TRIGGER chat_files_unused AFTER DELETE ON chat_messages WHEN old.value LIKE '%"files"%'
BEGIN
    DELETE FROM chat_files WHERE id IN (SELECT f.value->>'id' FROM json_each(old.value,'$.files') f)
        AND NOT EXISTS (SELECT 1 FROM chat_messages m, json_each(m.value,'$.files') f
            WHERE m.value LIKE '%"files"%' AND f.value->>'id'=chat_files.id);
END;
