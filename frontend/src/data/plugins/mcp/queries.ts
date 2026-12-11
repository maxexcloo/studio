import { api } from "../../../api/client.ts";
import type { McpToken } from "../../../api/types.gen.ts";
import { queryOptions } from "../../cache/options.ts";

export type { McpToken };

export const mcpKeys = { tokens: ["plugin", "mcp", "tokens"] } as const;

export const mcpQueries = {
  /** The account's MCP tokens by label; a token's secret shows only once, as it is issued. */
  tokens: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/plugins/mcp/tokens", { signal }),
      queryKey: mcpKeys.tokens,
    }),
};
