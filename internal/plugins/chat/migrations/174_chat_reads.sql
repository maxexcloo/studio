-- How far each account has read each of its chats, which its preferences held for every chat it ever
-- opened, deleted ones included. Only those of chats that are still there come across.
CREATE TABLE chat_reads (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    conversation_id TEXT NOT NULL REFERENCES chat_conversations(id) ON DELETE CASCADE,
    at INTEGER NOT NULL DEFAULT 0,
    message_id INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (account_id, conversation_id)
) WITHOUT ROWID;
CREATE INDEX chat_reads_conversation ON chat_reads(conversation_id);
INSERT INTO chat_reads(account_id, conversation_id, at, message_id)
SELECT p.account_id, c.id, coalesce(r.value->>'at', 0), coalesce(r.value->>'message', 0)
FROM account_preferences p, json_each(p.value, '$.chatRead') r
    JOIN chat_conversations c ON c.id = r.key AND c.account_id = p.account_id
WHERE r.type = 'object';
UPDATE account_preferences SET value = json_remove(value, '$.chatRead') WHERE json_type(value, '$.chatRead') IS NOT NULL;
