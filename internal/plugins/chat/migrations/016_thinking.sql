-- How hard the conversation's model thinks: off, low, medium or high; empty leaves it to the model.
ALTER TABLE chat_conversations ADD COLUMN thinking TEXT NOT NULL DEFAULT '';
