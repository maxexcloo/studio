-- The client that made chat work, such as the MCP client's name.
ALTER TABLE media ADD COLUMN origin_detail TEXT NOT NULL DEFAULT '';
ALTER TABLE jobs ADD COLUMN origin_detail TEXT NOT NULL DEFAULT '';
