-- Messages form a tree: each sent message follows its parent (0 for a first message), and an edit
-- or regenerated reply starts a sibling instead of replacing what it changes. The conversation
-- shows the branch that ends at its head. Today's flat chats become one branch each.
ALTER TABLE chat_messages ADD COLUMN parent INTEGER NOT NULL DEFAULT 0;
ALTER TABLE chat_conversations ADD COLUMN head INTEGER NOT NULL DEFAULT 0;
UPDATE chat_messages SET parent = COALESCE((SELECT MAX(p.id) FROM chat_messages p
    WHERE p.conversation_id = chat_messages.conversation_id AND p.id < chat_messages.id AND p.queue = ''), 0)
WHERE queue = '';
UPDATE chat_conversations SET head = COALESCE((SELECT MAX(id) FROM chat_messages
    WHERE conversation_id = chat_conversations.id AND queue = ''), 0);
CREATE INDEX chat_message_children ON chat_messages(conversation_id, parent) WHERE queue = '';
