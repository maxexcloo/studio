-- A message sent while a reply runs waits as "next" for the following turn, or as "steer" for the
-- running turn's next step, with whether its turn may generate.
ALTER TABLE chat_messages ADD COLUMN queue TEXT NOT NULL DEFAULT '' CHECK(queue IN ('','next','steer'));
ALTER TABLE chat_messages ADD COLUMN allow_generation INTEGER NOT NULL DEFAULT 0;
