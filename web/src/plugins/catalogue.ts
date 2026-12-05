import type { Catalogue } from "./registry.ts";

/** Every web plugin, keyed by the Go plugin ID it pairs with. Each loads as its own chunk. */
export const catalogue: Catalogue = {
  chat: () => import("./chat/index.ts"),
  compare: () => import("./compare/index.ts"),
  dream: () => import("./dream/index.ts"),
  library: () => import("./library/index.ts"),
  mcp: () => import("./mcp/index.ts"),
  taste: () => import("./taste/index.ts"),
};
