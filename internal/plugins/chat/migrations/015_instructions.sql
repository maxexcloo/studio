-- The person's own instructions for the conversation, sent before Studio's.
ALTER TABLE chat_conversations ADD COLUMN instructions TEXT NOT NULL DEFAULT '';
