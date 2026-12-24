import { api } from "../../../api/client.ts";
import type { McpToken } from "../../../api/types.gen.ts";
import { queryOptions } from "../../cache/options.ts";

export type { McpToken };

export const mcpKeys = {
  servers: ["plugin", "mcp", "servers"],
  tokens: ["plugin", "mcp", "tokens"],
} as const;

export const mcpQueries = {
  /** The account's outside servers by name, without their tokens. */
  servers: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/mcp/servers"),
      queryKey: mcpKeys.servers,
    }),
  /** The account's MCP tokens by label, without their secrets. */
  tokens: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/mcp/tokens"),
      queryKey: mcpKeys.tokens,
    }),
};
