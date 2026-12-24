-- The outside MCP servers whose tools the chat offers, as a JSON list of their IDs.
ALTER TABLE chat_conversations ADD COLUMN servers TEXT NOT NULL DEFAULT '[]';
