-- What the person chose for each of a server's tools, by the server's own name: "off" keeps it
-- from Chat.
ALTER TABLE mcp_servers ADD COLUMN tools TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(tools));
