-- The message the person is writing and hasn't sent, so it follows them to another device.
ALTER TABLE chat_conversations ADD COLUMN draft TEXT NOT NULL DEFAULT '';
