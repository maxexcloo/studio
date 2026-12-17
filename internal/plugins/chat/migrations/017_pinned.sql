-- Pinned conversations head the list.
ALTER TABLE chat_conversations ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
