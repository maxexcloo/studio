-- migration: 001_tokens.sql
CREATE TABLE mcp_tokens (
	id TEXT PRIMARY KEY,
	account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
	label TEXT NOT NULL,
	token_hash TEXT NOT NULL UNIQUE,
	created_at INTEGER NOT NULL
);
CREATE INDEX mcp_tokens_owner ON mcp_tokens(account_id);
-- migration: 002_uploads.sql
CREATE TABLE mcp_upload_claims (
    nonce TEXT PRIMARY KEY,
    expires_at INTEGER NOT NULL
);
-- migration: 003_client.sql
-- The name the token's MCP client gave when it last initialised, kept on what it makes.
ALTER TABLE mcp_tokens ADD COLUMN client TEXT NOT NULL DEFAULT '';
-- migration: 004_claim_milliseconds.sql
-- Upload claims expire in milliseconds, as every other timestamp is.
UPDATE mcp_upload_claims SET expires_at = expires_at * 1000;
-- migration: 005_sealed.sql
-- The token itself, encrypted with the signing key so its own account can see it again; tokens
-- made before this have none.
ALTER TABLE mcp_tokens ADD COLUMN sealed BLOB;
-- migration: 006_servers.sql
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
-- migration: 007_server_tools.sql
-- What the person chose for each of a server's tools, by the server's own name: "off" keeps it
-- from Chat.
ALTER TABLE mcp_servers ADD COLUMN tools TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(tools));
-- migration: 008_default_servers.sql
-- Servers ticked for every new chat, which each chat can still untick.
ALTER TABLE mcp_servers ADD COLUMN ticked INTEGER NOT NULL DEFAULT 0;
-- migration: 009_shared_servers.sql
-- Servers an administrator offers to everyone, whose chats can tick them as their own.
ALTER TABLE mcp_servers ADD COLUMN shared INTEGER NOT NULL DEFAULT 0;
