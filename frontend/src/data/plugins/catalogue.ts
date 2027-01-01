import type { Catalogue } from "./registry.ts";

/** Every web plugin, keyed by the Go plugin ID it pairs with. Each loads as its own chunk. */
export const catalogue: Catalogue = {
  chat: () => import("../../features/chat/events.ts"),
  civitai: () => import("../../features/civitai/events.ts"),
  compare: () => import("../../features/compare/events.ts"),
  dream: () => import("../../features/dream/events.ts"),
  mcp: () => import("../../features/mcp/events.ts"),
  reddit: () => import("../../features/reddit/events.ts"),
  shares: () => import("../../features/shares/events.ts"),
  storyboard: () => import("../../features/storyboard/events.ts"),
  taste: () => import("../../features/taste/events.ts"),
};
