// The outside MCP servers and the account's tokens, which Chat and Settings read.
import { api } from "../../api/client.ts";
import { queryOptions } from "../cache/options.ts";

export const mcpKeys = {
  servers: ["plugin", "mcp", "servers"],
  serverTools: (id: string) => ["plugin", "mcp", "servers", id, "tools"],
  tokens: ["plugin", "mcp", "tokens"],
} as const;

/** The account's outside servers by name, without their tokens. */
export const serversQuery = () =>
  queryOptions({
    queryFn: () => api.request("GET /api/plugins/mcp/servers"),
    queryKey: mcpKeys.servers,
  });
