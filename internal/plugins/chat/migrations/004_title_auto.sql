-- A new conversation is titled by its model after the first reply, unless renamed first.
ALTER TABLE chat_conversations ADD COLUMN title_auto INTEGER NOT NULL DEFAULT 0;
