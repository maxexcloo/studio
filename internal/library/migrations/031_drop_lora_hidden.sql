UPDATE library_items SET data = json_remove(data, '$.hidden') WHERE kind = 'loras' AND data ->> '$.hidden' IS NOT NULL;
