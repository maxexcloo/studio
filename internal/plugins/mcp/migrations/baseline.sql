CREATE TABLE mcp_tokens (
    id TEXT PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    label TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL,
    client TEXT NOT NULL DEFAULT '',
    sealed BLOB
);
CREATE INDEX mcp_tokens_owner ON mcp_tokens(account_id);

CREATE TABLE mcp_upload_claims (
    nonce TEXT PRIMARY KEY,
    expires_at INTEGER NOT NULL
);

CREATE TABLE mcp_servers (
    id TEXT PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    address TEXT NOT NULL,
    sealed BLOB,
    created_at INTEGER NOT NULL,
    tools TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(tools)),
    ticked INTEGER NOT NULL DEFAULT 0,
    shared INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX mcp_servers_owner ON mcp_servers(account_id);
