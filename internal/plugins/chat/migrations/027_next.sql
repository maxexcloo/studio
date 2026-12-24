-- Short messages the person might send after the newest reply, as a JSON list.
ALTER TABLE chat_conversations ADD COLUMN next TEXT NOT NULL DEFAULT '[]';
