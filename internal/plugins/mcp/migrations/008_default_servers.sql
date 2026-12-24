-- Servers ticked for every new chat, which each chat can still untick.
ALTER TABLE mcp_servers ADD COLUMN ticked INTEGER NOT NULL DEFAULT 0;
