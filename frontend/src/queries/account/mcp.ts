// The outside MCP servers an account may call, which Chat and Settings both list.
import { useQuery } from "@tanstack/solid-query";

import { serversQuery } from "../../data/plugin-cache/mcp";

/** The outside MCP servers Chat may call; none are read while the MCP plugin is off. */
export const useMcpServers = (enabled: () => boolean) =>
  useQuery(() => ({
    ...serversQuery(),
    enabled: enabled(),
    select: (servers) => servers ?? [],
  }));
