import type { Catalogue } from "./registry.ts";

/** Every web plugin, keyed by the Go plugin ID it pairs with. Each loads as its own chunk. */
export const catalogue: Catalogue = {
  chat: () => import("./chat/index.ts"),
  civitai: () => import("./civitai/index.ts"),
  compare: () => import("../../features/compare/events.ts"),
  dream: () => import("./dream/index.ts"),
  mcp: () => import("./mcp/index.ts"),
  reddit: () => import("../../features/reddit/events.ts"),
  shares: () => import("../../features/shares/events.ts"),
  storyboard: () => import("./storyboard/index.ts"),
  taste: () => import("../../features/taste/events.ts"),
};
