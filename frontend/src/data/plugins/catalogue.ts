import type { Catalogue } from "./registry.ts";

/** Every web plugin, keyed by the Go plugin ID it pairs with. Each loads as its own chunk. */
export const catalogue: Catalogue = {
  chat: () => import("./chat/index.ts"),
  civitai: () => import("./civitai/index.ts"),
  compare: () => import("./compare/index.ts"),
  dream: () => import("./dream/index.ts"),
  mcp: () => import("./mcp/index.ts"),
  reddit: () => import("./reddit/index.ts"),
  shares: () => import("./shares/index.ts"),
  storyboard: () => import("./storyboard/index.ts"),
  taste: () => import("./taste/index.ts"),
};
