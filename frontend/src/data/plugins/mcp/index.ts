import { invalidate } from "../../cache/lists.ts";
// MCP's events: changing a server or token on any device refreshes the account's list of them. The
// keys are mcpKeys', written out so these handlers load without the queries.
import type { StudioPlugin } from "../define.ts";

export default {
  events: {
    "mcp.server.changed": (_, client) =>
      invalidate(client, { queryKey: ["plugin", "mcp", "servers"] }),
    "mcp.token.changed": (_, client) =>
      invalidate(client, { queryKey: ["plugin", "mcp", "tokens"] }),
  },
  id: "mcp",
} satisfies StudioPlugin;
