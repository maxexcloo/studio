-- Upload claims expire in milliseconds, as every other timestamp is.
UPDATE mcp_upload_claims SET expires_at = expires_at * 1000;
