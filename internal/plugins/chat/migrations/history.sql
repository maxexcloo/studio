-- migration: 001_chat.sql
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
-- migration: 002_recreations.sql
CREATE TABLE chat_recreations (
    media_id INTEGER PRIMARY KEY REFERENCES media(id) ON DELETE CASCADE,
    description TEXT NOT NULL,
    recreation TEXT NOT NULL CHECK(json_valid(recreation))
);
-- migration: 003_result_turns.sql
-- Results a chat turn's tools queued name the conversation, and each turn's results make one run.
UPDATE media SET origin_ref = t.conversation_id, set_id = 'chat:' || t.conversation_id || ':' || t.turn
FROM (SELECT DISTINCT m.conversation_id, m.turn, r.id AS media_id
    FROM chat_messages m, json_tree(iif(json_valid(m.value ->> '$.content'), m.value ->> '$.content', '{}')) n, media r
    WHERE m.role = 'tool' AND n.key = 'id' AND n.path LIKE '%.jobs[%]' AND r.job_id = n.value) t
WHERE media.id = t.media_id AND media.origin = 'chat';
-- migration: 004_title_auto.sql
-- A new conversation is titled by its model after the first reply, unless renamed first.
ALTER TABLE chat_conversations ADD COLUMN title_auto INTEGER NOT NULL DEFAULT 0;
-- migration: 005_librechat.sql
-- LibreChat conversations imported as chats, by LibreChat's conversation ID (the chat's ID), with
-- the hash of what was written. A row outlives its chat so a deleted import stays deleted until
-- LibreChat changes it.
CREATE TABLE chat_librechat (
    conversation_id TEXT PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    hash TEXT NOT NULL
);
-- migration: 006_context_from.sql
-- The oldest message the conversation's last turn sent its model; earlier ones fell outside its context.
ALTER TABLE chat_conversations ADD COLUMN context_from INTEGER NOT NULL DEFAULT 0;
-- migration: 007_roles_recreations.sql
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
-- migration: 008_message_role.sql
-- A message's role is its column; its value no longer repeats it.
UPDATE chat_messages SET value = json_remove(value, '$.role');
-- migration: 009_message_content.sql
-- A message's text, which search reads, leaves its JSON for a column of its own.
ALTER TABLE chat_messages ADD COLUMN content TEXT NOT NULL DEFAULT '';
UPDATE chat_messages SET content = coalesce(value->>'$.content', ''), value = json_remove(value, '$.content');
-- migration: 010_queue.sql
-- A message sent while a reply runs waits as "next" for the following turn, or as "steer" for the
-- running turn's next step, with whether its turn may generate.
ALTER TABLE chat_messages ADD COLUMN queue TEXT NOT NULL DEFAULT '' CHECK(queue IN ('','next','steer'));
ALTER TABLE chat_messages ADD COLUMN allow_generation INTEGER NOT NULL DEFAULT 0;
-- migration: 011_generation_models.sql
-- The image and video models a queued message's turn generates on, as the person picked them.
ALTER TABLE chat_messages ADD COLUMN image_model TEXT NOT NULL DEFAULT '';
ALTER TABLE chat_messages ADD COLUMN video_model TEXT NOT NULL DEFAULT '';
-- migration: 012_versions.sql
-- Messages form a tree: each sent message follows its parent (0 for a first message), and an edit
-- or regenerated reply starts a sibling instead of replacing what it changes. The conversation
-- shows the branch that ends at its head. Today's flat chats become one branch each.
ALTER TABLE chat_messages ADD COLUMN parent INTEGER NOT NULL DEFAULT 0;
ALTER TABLE chat_conversations ADD COLUMN head INTEGER NOT NULL DEFAULT 0;
UPDATE chat_messages SET parent = COALESCE((SELECT MAX(p.id) FROM chat_messages p
    WHERE p.conversation_id = chat_messages.conversation_id AND p.id < chat_messages.id AND p.queue = ''), 0)
WHERE queue = '';
UPDATE chat_conversations SET head = COALESCE((SELECT MAX(id) FROM chat_messages
    WHERE conversation_id = chat_conversations.id AND queue = ''), 0);
CREATE INDEX chat_message_children ON chat_messages(conversation_id, parent) WHERE queue = '';
-- migration: 013_drop_librechat.sql
-- Studio no longer imports LibreChat conversations; the chats it imported stay.
DROP TABLE chat_librechat;
-- migration: 014_draft.sql
-- The message the person is writing and hasn't sent, so it follows them to another device.
ALTER TABLE chat_conversations ADD COLUMN draft TEXT NOT NULL DEFAULT '';
-- migration: 015_instructions.sql
-- The person's own instructions for the conversation, sent before Studio's.
ALTER TABLE chat_conversations ADD COLUMN instructions TEXT NOT NULL DEFAULT '';
-- migration: 016_thinking.sql
-- How hard the conversation's model thinks: off, low, medium or high; empty leaves it to the model.
ALTER TABLE chat_conversations ADD COLUMN thinking TEXT NOT NULL DEFAULT '';
-- migration: 017_pinned.sql
-- Pinned conversations head the list.
ALTER TABLE chat_conversations ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
-- migration: 018_files.sql
-- PDFs and text files attached to chat messages, which carry their IDs.
CREATE TABLE chat_files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    mime TEXT NOT NULL,
    data BLOB NOT NULL
);
-- migration: 019_file_upkeep.sql
-- When files were uploaded, so ones never attached can be cleared after a day.
ALTER TABLE chat_files ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0;
-- A file goes with the last message that attaches it, whether the message or its chat is deleted.
CREATE TRIGGER chat_files_unused AFTER DELETE ON chat_messages WHEN old.value LIKE '%"files"%'
BEGIN
    DELETE FROM chat_files WHERE id IN (SELECT f.value->>'id' FROM json_each(old.value,'$.files') f)
        AND NOT EXISTS (SELECT 1 FROM chat_messages m, json_each(m.value,'$.files') f
            WHERE m.value LIKE '%"files"%' AND f.value->>'id'=chat_files.id);
END;
-- migration: 020_queued_files.sql
-- A queued message leaves the queue as a new row when it is sent, so its files stay; one removed
-- unsent loses them to the one-day sweep of files no message attaches.
DROP TRIGGER chat_files_unused;
CREATE TRIGGER chat_files_unused AFTER DELETE ON chat_messages WHEN old.queue='' AND old.value LIKE '%"files"%'
BEGIN
    DELETE FROM chat_files WHERE id IN (SELECT f.value->>'id' FROM json_each(old.value,'$.files') f)
        AND NOT EXISTS (SELECT 1 FROM chat_messages m, json_each(m.value,'$.files') f
            WHERE m.value LIKE '%"files"%' AND f.value->>'id'=chat_files.id);
END;
-- migration: 021_failure_reason.sql
-- A refusal keeps the model's reason on its own line, under the plain sentence the thread shows.
UPDATE chat_conversations SET error = 'The model refused this reply' || char(10) || substr(error, 31)
WHERE error LIKE 'The model refused this reply: %';
-- migration: 022_could_not_reply.sql
-- A provider's error, a refusal or otherwise, reads as the model not replying.
UPDATE chat_conversations SET error = 'The model could not reply' || substr(error, 29)
WHERE error LIKE 'The model refused this reply' || char(10) || '%';
-- migration: 023_drop_generation_picks.sql
-- Every turn may generate, on the account's default models or those the assistant names.
ALTER TABLE chat_messages DROP COLUMN allow_generation;
ALTER TABLE chat_messages DROP COLUMN image_model;
ALTER TABLE chat_messages DROP COLUMN video_model;
-- migration: 024_summary.sql
-- What turns left out of the model's context said, and the message the summary runs up to.
ALTER TABLE chat_conversations ADD COLUMN summary TEXT NOT NULL DEFAULT '';
ALTER TABLE chat_conversations ADD COLUMN summary_to INTEGER NOT NULL DEFAULT 0;
-- migration: 025_variety.sql
-- How far a batch's prompts differ: low or high, or empty for between.
ALTER TABLE chat_conversations ADD COLUMN variety TEXT NOT NULL DEFAULT '';
-- migration: 026_servers.sql
-- The outside MCP servers whose tools the chat offers, as a JSON list of their IDs.
ALTER TABLE chat_conversations ADD COLUMN servers TEXT NOT NULL DEFAULT '[]';
-- migration: 027_next.sql
-- Short messages the person might send after the newest reply, as a JSON list.
ALTER TABLE chat_conversations ADD COLUMN next TEXT NOT NULL DEFAULT '[]';
-- migration: 028_allowed.sql
-- The outside tool the person last allowed in this chat, which its next call runs without asking.
ALTER TABLE chat_conversations ADD COLUMN allowed TEXT NOT NULL DEFAULT '';
-- migration: 029_file_indexes.sql
CREATE INDEX IF NOT EXISTS chat_files_account ON chat_files(account_id);
CREATE INDEX IF NOT EXISTS chat_files_created ON chat_files(created_at);
