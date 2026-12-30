// The outside MCP servers an account may call, which Chat and Settings both list.
import { useQuery } from "@tanstack/solid-query";

import { api } from "../../api/client";
import { queryOptions } from "../../data/cache/options";

export const mcpKeys = {
  servers: ["plugin", "mcp", "servers"],
  tokens: ["plugin", "mcp", "tokens"],
} as const;

/** The account's outside servers by name, without their tokens. */
const serversQuery = () =>
  queryOptions({
    queryFn: () => api.request("GET /api/plugins/mcp/servers"),
    queryKey: mcpKeys.servers,
  });

/** The outside MCP servers Chat may call; none are read while the MCP plugin is off. */
export const useMcpServers = (enabled: () => boolean) =>
  useQuery(() => ({
    ...serversQuery(),
    enabled: enabled(),
    select: (servers) => servers ?? [],
  }));
