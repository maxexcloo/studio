-- How far a batch's prompts differ: low or high, or empty for between.
ALTER TABLE chat_conversations ADD COLUMN variety TEXT NOT NULL DEFAULT '';
