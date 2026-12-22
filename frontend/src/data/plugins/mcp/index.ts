import { invalidate } from "../../cache/lists.ts";
// MCP's events: issuing or revoking a token on any device refreshes the account's token list. The
// key is mcpKeys.tokens, written out so these handlers load without the queries.
import type { StudioPlugin } from "../define.ts";

export default {
  events: {
    "mcp.token.changed": (_, client) =>
      invalidate(client, { queryKey: ["plugin", "mcp", "tokens"] }),
  },
  id: "mcp",
} satisfies StudioPlugin;
