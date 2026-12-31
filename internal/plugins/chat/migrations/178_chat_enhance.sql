-- A chat's own Enhance: the level its prompts are rewritten at, off for every chat there is so each keeps
-- running them as written, and its add-ons as JSON, NULL while it follows the account's.
ALTER TABLE chat_conversations ADD COLUMN enhance TEXT NOT NULL DEFAULT 'off';
ALTER TABLE chat_conversations ADD COLUMN enhance_add_ons TEXT;
