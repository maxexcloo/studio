// MCP's events: issuing or revoking a token on any device refreshes the account's token list. The
// key is mcpKeys.tokens, written out so these handlers load without the queries.
import type { StudioPlugin } from "../define.ts";

export default {
  events: {
    "mcp.token.changed": (_, client) =>
      void client.invalidateQueries({ queryKey: ["plugin", "mcp", "tokens"] }),
  },
  id: "mcp",
  title: "MCP",
} satisfies StudioPlugin;
