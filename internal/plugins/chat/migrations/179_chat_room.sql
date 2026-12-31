-- How much of its model's context a chat has left, in percent and -1 while not known, and whether the
-- person corrected the summary of the messages left out, whose facts then stay as it is rewritten.
ALTER TABLE chat_conversations ADD COLUMN room_left INTEGER NOT NULL DEFAULT -1;
ALTER TABLE chat_conversations ADD COLUMN summary_corrected INTEGER NOT NULL DEFAULT 0;
