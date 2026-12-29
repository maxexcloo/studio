-- What a preset sets up in a chat beside its model, thinking, instructions and Variety: how freely it
-- writes, NULL for the model's own, and the model that answers where its own fails or refuses.
ALTER TABLE chat_conversations ADD COLUMN temperature REAL;
ALTER TABLE chat_conversations ADD COLUMN top_p REAL;
ALTER TABLE chat_conversations ADD COLUMN fallback_model TEXT NOT NULL DEFAULT '';
