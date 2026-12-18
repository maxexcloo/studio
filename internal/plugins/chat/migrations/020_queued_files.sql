-- A queued message leaves the queue as a new row when it is sent, so its files stay; one removed
-- unsent loses them to the one-day sweep of files no message attaches.
DROP TRIGGER chat_files_unused;
CREATE TRIGGER chat_files_unused AFTER DELETE ON chat_messages WHEN old.queue='' AND old.value LIKE '%"files"%'
BEGIN
    DELETE FROM chat_files WHERE id IN (SELECT f.value->>'id' FROM json_each(old.value,'$.files') f)
        AND NOT EXISTS (SELECT 1 FROM chat_messages m, json_each(m.value,'$.files') f
            WHERE m.value LIKE '%"files"%' AND f.value->>'id'=chat_files.id);
END;
