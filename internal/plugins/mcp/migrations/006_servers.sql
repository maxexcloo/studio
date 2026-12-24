-- The outside MCP servers an account's chats may call, each with its bearer token encrypted with
-- the signing key, or NULL for a server that takes none.
CREATE TABLE mcp_servers (
	id TEXT PRIMARY KEY,
	account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
	name TEXT NOT NULL,
	address TEXT NOT NULL,
	sealed BLOB,
	created_at INTEGER NOT NULL
);
CREATE INDEX mcp_servers_owner ON mcp_servers(account_id);
