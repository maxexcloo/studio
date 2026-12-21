-- What turns left out of the model's context said, and the message the summary runs up to.
ALTER TABLE chat_conversations ADD COLUMN summary TEXT NOT NULL DEFAULT '';
ALTER TABLE chat_conversations ADD COLUMN summary_to INTEGER NOT NULL DEFAULT 0;
