-- A message's role is its column; its value no longer repeats it.
UPDATE chat_messages SET value = json_remove(value, '$.role');
