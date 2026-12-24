-- Servers an administrator offers to everyone, whose chats can tick them as their own.
ALTER TABLE mcp_servers ADD COLUMN shared INTEGER NOT NULL DEFAULT 0;
