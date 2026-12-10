-- A message's text, which search reads, leaves its JSON for a column of its own.
ALTER TABLE chat_messages ADD COLUMN content TEXT NOT NULL DEFAULT '';
UPDATE chat_messages SET content = coalesce(value->>'$.content', ''), value = json_remove(value, '$.content');
