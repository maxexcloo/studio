-- The token itself, encrypted with the signing key so its own account can see it again; tokens
-- made before this have none.
ALTER TABLE mcp_tokens ADD COLUMN sealed BLOB;
