-- The oldest message the conversation's last turn sent its model; earlier ones fell outside its context.
ALTER TABLE chat_conversations ADD COLUMN context_from INTEGER NOT NULL DEFAULT 0;
