// MCP's events: changing a server or token on any device refreshes the account's list of them. The
// keys are mcpKeys', in queries/account/mcp.ts, written out so these handlers load without the queries.
import { invalidate } from "../cache/lists.ts";
import type { StudioPlugin } from "./define.ts";

export default {
  events: {
    "mcp.server.changed": (_, client) =>
      invalidate(client, { queryKey: ["plugin", "mcp", "servers"] }),
    "mcp.token.changed": (_, client) =>
      invalidate(client, { queryKey: ["plugin", "mcp", "tokens"] }),
  },
  id: "mcp",
} satisfies StudioPlugin;
