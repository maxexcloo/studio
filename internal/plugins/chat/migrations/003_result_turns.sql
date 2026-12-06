-- Results a chat turn's tools queued name the conversation, and each turn's results make one run.
UPDATE media SET origin_ref = t.conversation_id, set_id = 'chat:' || t.conversation_id || ':' || t.turn
FROM (SELECT DISTINCT m.conversation_id, m.turn, r.value AS media_id
    FROM chat_messages m, json_tree(iif(json_valid(m.value ->> '$.content'), m.value ->> '$.content', '{}')) n, jobs j, json_each(j.result_ids) r
    WHERE m.role = 'tool' AND n.key = 'id' AND n.path LIKE '%.jobs[%]' AND j.id = n.value) t
WHERE media.id = t.media_id AND media.origin = 'chat';
