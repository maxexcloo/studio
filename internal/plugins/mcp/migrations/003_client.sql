-- The name the token's MCP client gave when it last initialised, kept on what it makes.
ALTER TABLE mcp_tokens ADD COLUMN client TEXT NOT NULL DEFAULT '';
