// MCP's events: changing a server or token on any device refreshes the account's list of them.
import { invalidate } from "../cache/lists.ts";
import { mcpKeys } from "../plugin-cache/mcp.ts";
import type { StudioPlugin } from "./define.ts";

export default {
  events: {
    "mcp.server.changed": (_, client) => invalidate(client, { queryKey: mcpKeys.servers }),
    "mcp.token.changed": (_, client) => invalidate(client, { queryKey: mcpKeys.tokens }),
  },
  id: "mcp",
} satisfies StudioPlugin;
