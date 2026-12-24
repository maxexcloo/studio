-- The outside tool the person last allowed in this chat, which its next call runs without asking.
ALTER TABLE chat_conversations ADD COLUMN allowed TEXT NOT NULL DEFAULT '';
